import { cloudflaredNames } from '../ingress/index.ts';
import { alertHost } from './alert-host.ts';
import { defineRule } from './define-rule.ts';
import { nixieProbeTargets } from './nixie-probe-targets.ts';
import { prometheusJob } from './prometheus-job.ts';
import { ruleEvaluationSeconds } from './rule-evaluation-seconds.ts';
import type { WatchedRule } from './types.ts';
import { volumeFillingQuery } from './volume-filling-query.ts';

const cloudflaredTargets = `up{namespace="${cloudflaredNames.namespace}", pod=~"${cloudflaredNames.name}-.*"}`;

// the chart's jobs whose series most rules read, so each one's loss blinds the rules
const requiredTargets = [
  'job="node-exporter",host!="geoffcloud-home"',
  'job="node-exporter",host="geoffcloud-home"',
  'job="kube-state-metrics"',
];

// a CronJob's interval, from its last scheduled run to its next
const cronJobInterval =
  '(kube_cronjob_next_schedule_time - kube_cronjob_status_last_schedule_time)';

// A restart and the reason it sets arrive in one kube-state-metrics scrape, 30s apart give or take
// jitter. A step of 15s reads each scrape's reason as the newest at some step, before the next
// scrape can replace it, so a kill counts only when its own restart left OOMKilled.
const containerOOMKill = [
  '(increase(kube_pod_container_status_restarts_total[2m]) > 0',
  'and on (namespace, pod, container)',
  'kube_pod_container_status_last_terminated_reason{reason="OOMKilled"} == 1)',
  '* on (namespace, pod) group_left (workload)',
  'max by (namespace, pod, workload) (namespace_workload_pod:kube_pod_owner:relabel)',
].join(' ');

// promtool's test engine stops a query that holds over 10,000 samples, and one 24h subquery at
// 15s holds more, so the day is read as four 6h subqueries that meet end to end.
const containerOOMKillsInDay = [0, 6, 12, 18]
  .map((hours) => `max_over_time((${containerOOMKill})[6h:15s] offset ${hours}h)`)
  .join(' or ');

const clusterRules: readonly WatchedRule[] = [
  defineRule({
    name: 'CronJobStale',
    folder: 'cluster',
    query: [
      '(',

      // Each branch keeps only its late series, because `or` drops a right-hand series whose
      // labels a left-hand one already holds, even one that is not late.

      // late: the last success is older than 1.5 intervals
      `  (time() - kube_cronjob_status_last_successful_time - 1.5 * ${cronJobInterval}) > 0`,

      // never succeeded: created more than 1.5 intervals ago, with no success yet
      `  or (time() - kube_cronjob_created - 1.5 * ${cronJobInterval}`,
      '    unless on (namespace, cronjob) kube_cronjob_status_last_successful_time) > 0',

      // stopped: the next scheduled time passed 10 minutes ago
      '  or (time() - kube_cronjob_next_schedule_time - 600) > 0',
      ')',
      'unless on (namespace, cronjob) kube_cronjob_spec_suspend == 1',
    ].join(' '),
    threshold: { op: '>', value: 0 },
    for: '10m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: "each CronJob succeeds within 1.5 times its schedule's interval",
    summary: '{{ $labels.namespace }}/{{ $labels.cronjob }} is {{ humanizeDuration $value }} late',
    impact: 'The work this CronJob does, such as a backup or a sync, has stopped landing.',
    firstStep:
      "Read the logs of the CronJob's last failed job, fix the cause, and run the job again.",
    dashboard: 'General / Kubernetes / Compute Resources / Namespace (Workloads) / CPU Usage',
    logQuery: '{namespace="{{ $labels.namespace }}", pod=~"{{ $labels.cronjob }}-.*"}',
    clears: 'A run of the CronJob succeeds.',
    ownerIf: 'The fix needs a credential or a quota that only the owner holds.',
  }),
  defineRule({
    name: 'VolumeFillingUp',
    folder: 'cluster',
    query: volumeFillingQuery,
    threshold: { op: '>', value: 0 },
    for: '15m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target:
      'each disk and ZFS pool keeps 10% free, and would not fill within 2 days at the rate of the last 2 days and of the last 12 hours',
    summary: `{{ $labels.volume }} on ${alertHost} is {{ $value | humanizePercentage }} full, and has under 10% free or fills within 2 days`,
    impact: 'Every service that writes to this disk or pool fails its writes once it fills.',
    firstStep:
      'Find what grew, with `du -xh --max-depth=3` on a disk or `zfs list -o space -r` on a pool, and stop the growth or raise the size in code.',
    dashboard: 'General / Node Exporter / Nodes / Disk Space Usage',
    clears: 'The disk or pool has 10% free and its trend no longer fills it within 2 days.',
    ownerIf: 'The fix needs a bigger disk that costs money.',
    runbook:
      '{{ if $labels.host }}docs/runbooks/home-server.md{{ else }}docs/runbooks/tank-cloud.md{{ end }}',
  }),
  defineRule({
    name: 'CertificateExpiresSoon',
    folder: 'cluster',
    query: [
      'label_replace(min by (job) (kubelet_certificate_manager_client_ttl_seconds),',
      '"certificate", "kubelet client", "", "")',
      'or label_replace(min by (job) (kubelet_certificate_manager_server_ttl_seconds),',
      '"certificate", "kubelet server", "", "")',
      'or label_replace(histogram_quantile(0.01, sum by (job, le)',
      '(rate(apiserver_client_certificate_expiration_seconds_bucket{job="apiserver"}[5m]))),',
      '"certificate", "apiserver client", "", "")',
    ].join(' '),
    threshold: { op: '<', value: 14 * 86_400 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: "each of k3s's certificates has 14 days left before it expires",
    summary: 'the {{ $labels.certificate }} certificate expires in {{ humanizeDuration $value }}',
    impact:
      'Once it expires, the kubelet or the API server refuses its clients, and the cluster stops.',
    firstStep:
      "Read k3s's journal for its certificate rotation, and rotate the certificate as k3s documents.",
    dashboard: 'General / Kubernetes / Kubelet / Running Kubelets',
    logQuery: `{job="journal", host="${alertHost}", unit="k3s.service"}`,
    clears: 'The certificate has 14 days left.',
    ownerIf: 'The rotation needs a restart of k3s that takes the cluster down.',
  }),

  defineRule({
    name: 'ContainerOOMKilled',
    folder: 'cluster',
    query: `count by (namespace, workload) (${containerOOMKillsInDay})`,
    threshold: { op: '>', value: 0 },
    for: '0m',
    eventCount: true,
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'no container of a workload is OOM-killed in a day',
    summary:
      '{{ $value }} container(s) of {{ $labels.namespace }}/{{ $labels.workload }} were OOM-killed in the last 24 hours',
    impact: 'The workload restarts and drops the work in flight at each kill.',
    firstStep:
      "Read the container's memory over the last day, then raise its memory limit in code or fix what grows.",
    dashboard: 'General / Kubernetes / Compute Resources / Workload / Memory Usage',
    logQuery: '{namespace="{{ $labels.namespace }}", pod=~"{{ $labels.workload }}-.*"}',
    clears: 'A day passes with no OOM kill in the workload.',
  }),

  // the tunnel serves while either pod holds a connection, so only zero across both is an outage
  defineRule({
    name: 'CloudflaredNoConnections',
    folder: 'cluster',
    query: `sum(cloudflared_tunnel_ha_connections and on (pod) (${cloudflaredTargets} == 1)) or vector(0)`,
    threshold: { op: '<', value: 1 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'cloudflared holds a tunnel connection to Cloudflare at all times',
    summary: 'cloudflared holds {{ $value }} tunnel connections to Cloudflare',
    impact:
      "Every public route on the shared tunnel is down; the atc gateway's own tunnel is not affected.",
    firstStep:
      "Read cloudflared's logs for why it can't connect, such as a revoked token or a DNS fault.",
    dashboard: 'General / cloudflared / Tunnel HA connections',
    logQuery: `{namespace="${cloudflaredNames.namespace}", pod=~"${cloudflaredNames.name}-.*"}`,
    clears: 'A cloudflared pod holds a connection for 5 minutes.',
  }),

  // A pool with no target covers a job whose pods are gone, where up has no series to be 0. The
  // absent() branches cover a job whose pool is gone too, such as a ServiceMonitor a chart upgrade
  // drops.
  defineRule({
    name: 'TargetDown',
    folder: 'cluster',
    query: [
      '(1 - up)',
      `or label_replace(prometheus_target_scrape_pool_targets{job="${prometheusJob}"} == bool 0,`,
      '"job", "$1", "scrape_job", "(.+)")',
      `or (${cloudflaredNames.replicas} - count by (job) (${cloudflaredTargets}))`,
      `or label_replace(${cloudflaredNames.replicas} * absent(${cloudflaredTargets}),`,
      `"job", "${cloudflaredNames.name}", "", "")`,
      ...requiredTargets.map((selector) => `or absent(up{${selector}})`),
    ].join(' '),
    threshold: { op: '>', value: 0 },
    for: '5m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'every target each scrape job declares is up',
    summary:
      'scrape job {{ $labels.job }}{{ with $labels.host }} on {{ . }}{{ end }} has {{ $value }} target(s) down or missing',
    impact: 'The rules that read this job go blind, so its own faults raise no alert.',
    firstStep:
      "Check that the job's pods run and that its ServiceMonitor or PodMonitor selects them, then read the target's error on Prometheus's targets page.",
    dashboard: 'General / Prometheus / Overview / Targets',
    logQuery: `{namespace="observability", pod=~"prometheus-.*"}`,
    clears: 'Every target of the job is up.',
  }),
  defineRule({
    name: 'PrometheusScrapeSampleLimitHit',
    folder: 'cluster',
    query: `increase(prometheus_target_scrapes_exceeded_sample_limit_total{job="${prometheusJob}"}[5m])`,
    threshold: { op: '>', value: 0 },
    for: '0m',
    eventCount: true,
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'no scrape exceeds its sample limit',
    summary: '{{ $value | humanize }} scrapes passed their sample limit in the last 5 minutes',
    impact: 'Prometheus drops the whole scrape, so the target looks down.',
    firstStep:
      "Find the target's new series on Prometheus's TSDB status page, then drop them or raise its limit in code.",
    dashboard: 'General / Prometheus / Overview / Targets',
    logQuery: `{namespace="observability", pod=~"prometheus-.*"}`,
    clears: '5 minutes pass with no scrape over its limit.',
  }),
];

// The cluster's own faults: its workloads, CronJobs, volumes, certificates and scrape targets.
export function buildClusterRules(watchNixie: boolean): readonly WatchedRule[] {
  // NixieUnavailable covers both failed and missing probes. Keep reporting a replica
  // deficit while the service still answers, or when the stack has no Nixie rule.
  // Count the evaluation at both ends of the five-minute hold.
  const probeWindowSeconds = 5 * 60 + ruleEvaluationSeconds;

  const covered = watchNixie
    ? [
        'unless on (namespace, statefulset) (kube_statefulset_status_replicas_ready{namespace="nixie", statefulset="nixie"} == 0',
        `unless on () max_over_time(probe_success{target="${nixieProbeTargets.availability}"}[${probeWindowSeconds}s]) == 1)`,
      ]
    : [];

  return [
    ...clusterRules,
    defineRule({
      name: 'WorkloadUnavailable',
      folder: 'cluster',
      query: [
        'label_replace(kube_deployment_spec_replicas - kube_deployment_status_replicas_ready,',
        '"workload", "$1", "deployment", "(.+)")',
        'or label_replace(kube_statefulset_replicas - kube_statefulset_status_replicas_ready,',
        '"workload", "$1", "statefulset", "(.+)")',
        ...covered,
      ].join(' '),
      threshold: { op: '>', value: 0 },
      for: '15m',
      noData: 'ok',
      acts: 'agent',
      repo: 'zgeoff/cloud',
      target: 'each Deployment and StatefulSet has every replica it wants ready within 15 minutes',
      summary:
        '{{ $labels.namespace }}/{{ $labels.workload }} has {{ $value }} fewer ready replica(s) than it wants',
      impact: 'The service this workload runs is down or short of capacity.',
      firstStep:
        "Read the workload's pod events and its last container logs, such as a crash loop, a failed image pull or a failing readiness probe, and fix the cause.",
      dashboard: 'General / Kubernetes / Compute Resources / Workload / CPU Usage',
      logQuery: '{namespace="{{ $labels.namespace }}", pod=~"{{ $labels.workload }}-.*"}',
      clears: 'Every replica the workload wants is ready.',
    }),
  ];
}
