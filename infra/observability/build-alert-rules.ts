import { topology } from '@zgeoff/cloud-topology';
import { cloudflaredNames } from '../ingress/index.ts';
import type { ATCDaemonEndpoint } from '../inputs/index.ts';
import { nixieGitSyncNames } from '../shared/nixie-git-sync-names.ts';
import { buildATCSignInRules } from './build-atc-sign-in-rules.ts';
import { buildDriveRules } from './build-drive-rules.ts';
import { buildHomeCopyAlertRules } from './build-home-copy-alert-rules.ts';
import { buildHostStateBackupRules } from './build-host-state-backup-rules.ts';
import { impHealthProbeTarget } from './imp-health-probe-target.ts';
import { nixieProbeTargets } from './nixie-probe-targets.ts';
import { toATCDaemonProbeTarget } from './to-atc-daemon-probe-target.ts';

export interface AlertRule {
  readonly alert: string;
  readonly expr: string;
  readonly for: string;

  // notice, not info: the chart's InfoInhibitor silences an info alert while no warning fires
  // beside it
  readonly labels: {
    readonly severity: 'critical' | 'warning' | 'notice';
    readonly dataset?: string;
    readonly pool?: string;
  };
  readonly annotations: { readonly summary: string; readonly description?: string };
}

export interface AlertRuleGroup {
  readonly name: string;
  readonly rules: readonly AlertRule[];
}

export interface AlertRuleInputs {
  readonly atcDaemons?: readonly ATCDaemonEndpoint[] | undefined;

  readonly nixieReadinessURL?: string | undefined;
  readonly nixieStopped?: boolean;
}

// written every minute by a host timer to node-exporter's textfile collector
// (nixos/modules/impd-local-health.nix)
const impdRules: readonly AlertRule[] = [
  {
    alert: 'ImpdLocalHealthDown',
    expr: 'impd_local_health_up == 0',
    for: '2m',
    labels: { severity: 'critical' },
    annotations: { summary: 'impd fails its loopback health check on geoffcloud-ovh.' },
  },
  {
    // five missed probes, or no probe metric at all (the timer, the textfile or
    // node-exporter is gone)
    alert: 'ImpdLocalHealthStale',
    expr: 'time() - impd_local_health_last_check_timestamp_seconds > 300 or absent(impd_local_health_up)',
    for: '2m',
    labels: { severity: 'warning' },
    annotations: { summary: 'impd health probe has not reported for over 5 minutes.' },
  },
];

// written hourly by a host timer (nixos/modules/host-build-lag.nix), so 3 hours is three missed
// checks
const hostBuildLagRules: readonly AlertRule[] = [
  {
    alert: 'HostBehindLatestBuild',
    expr: 'host_build_lag_seconds > 86400',
    for: '0m',
    labels: { severity: 'warning' },
    annotations: {
      summary:
        'geoffcloud-ovh has run an older {{ $labels.part }} than the latest green main build for over 24 hours; switch the host.',
    },
  },
  {
    alert: 'HostBuildLagStale',
    expr: 'time() - host_build_lag_last_check_timestamp_seconds > 10800 or absent(host_build_lag_last_check_timestamp_seconds)',
    for: '5m',
    labels: { severity: 'warning' },
    annotations: { summary: 'The host build lag check has not reported for over 3 hours.' },
  },
];

// written after each run of the host's skills folders timer that updated every folder
// (nixos/modules/boxxy-skills.nix), every 10 minutes, so an hour is six missed or failed runs
const boxxySkillsRules: readonly AlertRule[] = [
  {
    alert: 'BoxxySkillsStale',
    expr: 'time() - boxxy_skills_last_success_timestamp_seconds > 3600 or absent(boxxy_skills_last_success_timestamp_seconds)',
    for: '5m',
    labels: { severity: 'warning' },
    annotations: {
      summary:
        'The skills folders on geoffcloud-ovh have not updated for over an hour, so a new skills pin can fail to start its agent sessions.',
      description: 'Read journalctl -u boxxy-skills on geoffcloud-ovh.',
    },
  },
];

// written by nixos/modules/agent-image-build.sh: 1 for the newest commit that changes images/agent
// while its build has a failed record or impd lists no images, 0 once a build passes. A
// newer commit takes the series over, so the alert resolves by itself.
const agentImageRules: readonly AlertRule[] = [
  {
    alert: 'AgentImageBuildFailed',
    expr: 'agent_image_build_failed == 1',

    // the build records a failure once and skips that commit until a person removes the record, so
    // the hold only keeps a briefly stale series from paging
    for: '15m',
    labels: { severity: 'warning' },
    annotations: {
      summary:
        'The agent image build of commit {{ $labels.commit }} failed or could not start, so the agent alias can still be on an older image.',
      description:
        'Read journalctl -u agent-image-build on geoffcloud-ovh, fix the cause, then remove /var/lib/agent-image-build/failed/{{ $labels.commit }} so the next run builds the commit again. If the journal says that impd listed no images, fix impd or its token; the next run then tries again by itself.',
    },
  },
];

// per target, so one dead exporter is named; replaces the chart's ratio-based TargetDown
const targetDownRule: AlertRule = {
  alert: 'TargetDown',
  expr: 'up == 0',
  for: '5m',
  labels: { severity: 'warning' },
  annotations: { summary: 'Scrape target {{ $labels.job }} {{ $labels.instance }} is down.' },
};

// Summed over both cloudflared pods: the tunnel serves while either pod holds a
// connection, so only zero across both is an outage. One pod down shows as TargetDown.
// A dead exporter must not look healthy: no series, or no cloudflared target up, fires too.
const cloudflaredRule: AlertRule = {
  alert: 'CloudflaredNoConnections',
  expr: [
    'sum(cloudflared_tunnel_ha_connections) == 0',
    'absent(cloudflared_tunnel_ha_connections)',
    `absent(up{namespace="${cloudflaredNames.namespace}", pod=~"${cloudflaredNames.name}-.*"} == 1)`,
  ].join(' or '),
  for: '5m',
  labels: { severity: 'critical' },
  annotations: { summary: 'cloudflared holds no tunnel connection to Cloudflare.' },
};

// Clients cannot reach impd when this probe fails, though the loopback check may pass. A failed
// TLS check or a body without "ready": true fails it too.
const impHealthRule: AlertRule = {
  alert: 'ImpHealthUnreachable',
  expr: `probe_success{target="${impHealthProbeTarget}"} == 0 or absent(probe_success{target="${impHealthProbeTarget}"})`,
  for: '5m',
  labels: { severity: 'critical' },
  annotations: {
    summary: `https://${topology.imp.apiHost}/health fails from the cluster over the tailnet.`,
  },
};

// Grafana at a 256Mi limit restarted 9 times on OOM kills with no alert, since
// KubePodCrashLooping needs a back-off that spaced restarts never hold.
const oomKilledRule: AlertRule = {
  alert: 'ContainerOOMKilled',
  expr: [
    'increase(kube_pod_container_status_restarts_total[10m]) > 0',
    'and on (namespace, pod, container)',
    'kube_pod_container_status_last_terminated_reason{reason="OOMKilled"} == 1',
  ].join(' '),
  for: '0m',
  labels: { severity: 'warning' },
  annotations: {
    summary:
      'Container {{ $labels.namespace }}/{{ $labels.pod }} {{ $labels.container }} was OOM-killed.',
  },
};

// The chart's rule fires on the fault rate alone, and each imp wake takes a burst of faults that
// the ZFS cache serves, so this one needs a memory or IO stall beside the faults. The chart's 15m
// hold would miss a 12-minute memory stall.
const majorPageFaultsRule: AlertRule = {
  alert: 'NodeMemoryMajorPagesFaults',
  expr: [
    'rate(node_vmstat_pgmajfault{job="node-exporter"}[5m]) > 500 and on (instance)',
    '(rate(node_pressure_memory_waiting_seconds_total{job="node-exporter"}[5m]) > 0.1',
    'or rate(node_pressure_io_stalled_seconds_total{job="node-exporter"}[5m]) > 0.1)',
  ].join(' '),
  for: '5m',
  labels: { severity: 'warning' },
  annotations: {
    summary:
      'geoffcloud-ovh takes {{ $value | humanize }} major page faults a second while memory or IO stalls its tasks.',
  },
};

// The chart's rule counts the reserved huge page pool as used memory, nearly half of the host, so it
// fires while the memory that the cluster and the host run in has room. This one leaves the pool out.
const memoryHighUtilizationRule: AlertRule = {
  alert: 'NodeMemoryHighUtilization',
  expr: [
    '100 - node_memory_MemAvailable_bytes{job="node-exporter"}',
    '/ (node_memory_MemTotal_bytes{job="node-exporter"}',
    '- node_memory_HugePages_Total{job="node-exporter"}',
    '* node_memory_Hugepagesize_bytes{job="node-exporter"}) * 100 > 90',
  ].join(' '),
  for: '15m',
  labels: { severity: 'warning' },
  annotations: {
    summary:
      'geoffcloud-ovh uses {{ $value | humanize }}% of its memory outside the huge page pool.',
  },
};

export function buildAlertRules(inputs: AlertRuleInputs = {}): readonly AlertRuleGroup[] {
  const atcRules = (inputs.atcDaemons ?? []).map((daemon) => buildATCDaemonRule(daemon));

  const nixieRules =
    inputs.nixieReadinessURL === undefined || inputs.nixieStopped === true
      ? []
      : [
          buildNixieTurnsRule(inputs.nixieReadinessURL),
          buildNixieDegradedRule(inputs.nixieReadinessURL),
          buildNixieDefinitionsStaleRule(),
        ];

  return [
    {
      name: 'geoff-cloud',
      rules: [
        ...impdRules,
        ...hostBuildLagRules,
        ...agentImageRules,
        ...boxxySkillsRules,
        targetDownRule,
        cloudflaredRule,
        ...atcRules,
        impHealthRule,
        ...nixieRules,
        oomKilledRule,
        majorPageFaultsRule,
        memoryHighUtilizationRule,
      ],
    },
    buildATCSignInRules(),
    buildDriveRules(),
    buildHostStateBackupRules(),
    { name: 'geoff-cloud-home-copy', rules: buildHomeCopyAlertRules() },
  ];
}

function buildATCDaemonRule(daemon: ATCDaemonEndpoint): AlertRule {
  const series = `probe_success{target="${toATCDaemonProbeTarget(daemon.name)}"}`;

  return {
    alert: 'ATCDaemonUnreachable',

    // A missing probe report fires too (unknown reachability, not proven downtime)
    expr: `${series} == 0 or absent(${series})`,
    for: '5m',
    labels: { severity: daemon.alertSeverity },

    // the absent() series has no instance label, so the summary carries the address
    annotations: {
      summary: `atc's daemon at ${daemon.address} is unreachable from the cluster.`,
    },
  };
}

function buildNixieTurnsRule(readinessURL: string): AlertRule {
  const series = `probe_success{target="${nixieProbeTargets.turns}"}`;

  return {
    // Failing turns leave nixie's readiness status and pod ready, so the chart's KubePodNotReady
    // misses them.
    alert: 'NixieTurnsFailing',
    expr: `${series} == 0 or absent(${series})`,
    for: '5m',
    labels: { severity: 'critical' },
    annotations: {
      summary: `nixie's turns keep failing, or ${readinessURL} does not report them passing.`,
    },
  };
}

function buildNixieDegradedRule(readinessURL: string): AlertRule {
  const series = `probe_success{target="${nixieProbeTargets.status}"}`;

  return {
    // A failing dependency leaves the pod ready, so the chart's KubePodNotReady misses it.
    alert: 'NixieDegraded',
    expr: `${series} == 0 or absent(${series})`,

    // KubePodNotReady's hold, so a dependency slow for a few minutes on a busy host stays quiet
    for: '15m',
    labels: { severity: 'warning' },
    annotations: {
      summary: `nixie at ${readinessURL} reports degraded or unready, or does not answer; its body names the part.`,
    },
  };
}

function buildNixieDefinitionsStaleRule(): AlertRule {
  const fetches = `git_sync_count_total{namespace="${nixieGitSyncNames.namespace}", container="${nixieGitSyncNames.container}", status=~"success|noop"}`;

  // the last minute in a day that ended within 2 minutes of a good fetch; a series holds no
  // timestamp of its last increase
  const lastFetch = `max(max_over_time(timestamp(increase(${fetches}[2m]) > 0)[1d:1m]))`;

  return {
    // git-sync retries a failed fetch and stays ready while nixie serves its last checkout, so the
    // chart's KubePodNotReady misses it
    alert: 'NixieDefinitionsStale',
    expr: `sum(increase(${fetches}[10m])) == 0 or absent(${fetches})`,
    for: '5m',
    labels: { severity: 'warning' },
    annotations: {
      summary: `nixie's git-sync reports no good fetch of the definitions in the last 10 minutes, so nixie serves the checkout of its last good fetch: {{ with query \`${lastFetch}\` }}{{ . | first | value | humanizeTimestamp }}{{ else }}none in the last day{{ end }}.`,
    },
  };
}
