import type { GrafanaRuleCase } from './types.ts';
import { volumeRuleCases } from './volume-rule-cases.ts';

const cloud = { acts: 'agent', repo: 'zgeoff/cloud' };

// The promtool cases of the cluster rules that watch its workloads, CronJobs, volumes and
// certificates.
export const clusterWorkloadRuleCases: readonly GrafanaRuleCase[] = [
  // an hourly backup in pepys; its schedule's interval is next_schedule_time less
  // last_schedule_time
  {
    rule: 'CronJobStale',
    outcome: 'fires',
    behaviour: 'fires when the first run of a CronJob fails and 1.5 intervals pass',
    series: [
      { series: 'kube_cronjob_created{namespace="pepys", cronjob="backup"}', values: '0x200' },
      {
        series: 'kube_cronjob_status_last_schedule_time{namespace="pepys", cronjob="backup"}',
        values: '3600x200',
      },
      {
        series: 'kube_cronjob_next_schedule_time{namespace="pepys", cronjob="backup"}',
        values: '7200x200',
      },
      { series: 'kube_cronjob_spec_suspend{namespace="pepys", cronjob="backup"}', values: '0x200' },
    ],
    evalTime: '110m',
    alerts: [
      {
        labels: { namespace: 'pepys', cronjob: 'backup', ...cloud },
        annotations: { summary: 'pepys/backup is 20m 0s late' },
      },
    ],
  },
  {
    rule: 'CronJobStale',
    outcome: 'fires',
    behaviour: 'fires when a run is missed for 10 minutes after its scheduled time',
    series: [
      { series: 'kube_cronjob_created{namespace="pepys", cronjob="backup"}', values: '0x200' },
      {
        series: 'kube_cronjob_status_last_schedule_time{namespace="pepys", cronjob="backup"}',
        values: '3600x200',
      },
      {
        series: 'kube_cronjob_status_last_successful_time{namespace="pepys", cronjob="backup"}',
        values: '3600x200',
      },
      {
        series: 'kube_cronjob_next_schedule_time{namespace="pepys", cronjob="backup"}',
        values: '7200x200',
      },
      { series: 'kube_cronjob_spec_suspend{namespace="pepys", cronjob="backup"}', values: '0x200' },
    ],
    evalTime: '145m',
    alerts: [
      {
        labels: { namespace: 'pepys', cronjob: 'backup', ...cloud },
        annotations: { summary: 'pepys/backup is 15m 0s late' },
      },
    ],
  },

  // the run at 1h succeeds, and the runs at 2h and 3h fail while the schedule moves on
  {
    rule: 'CronJobStale',
    outcome: 'fires',
    behaviour: 'fires when runs keep failing and the last success is 1.5 intervals old',
    series: [
      { series: 'kube_cronjob_created{namespace="pepys", cronjob="backup"}', values: '0x240' },
      {
        series: 'kube_cronjob_status_last_schedule_time{namespace="pepys", cronjob="backup"}',
        values: '3600x119 7200x59 10800x59',
      },
      {
        series: 'kube_cronjob_status_last_successful_time{namespace="pepys", cronjob="backup"}',
        values: '3600x240',
      },
      {
        series: 'kube_cronjob_next_schedule_time{namespace="pepys", cronjob="backup"}',
        values: '7200x119 10800x59 14400x59',
      },
      { series: 'kube_cronjob_spec_suspend{namespace="pepys", cronjob="backup"}', values: '0x240' },
    ],
    evalTime: '165m',
    alerts: [
      {
        labels: { namespace: 'pepys', cronjob: 'backup', ...cloud },
        annotations: { summary: 'pepys/backup is 15m 0s late' },
      },
    ],
  },
  {
    rule: 'CronJobStale',
    outcome: 'clears',
    behaviour: 'stays quiet for a suspended CronJob whose first run failed',
    series: [
      { series: 'kube_cronjob_created{namespace="pepys", cronjob="backup"}', values: '0x200' },
      {
        series: 'kube_cronjob_status_last_schedule_time{namespace="pepys", cronjob="backup"}',
        values: '3600x200',
      },
      {
        series: 'kube_cronjob_next_schedule_time{namespace="pepys", cronjob="backup"}',
        values: '7200x200',
      },
      { series: 'kube_cronjob_spec_suspend{namespace="pepys", cronjob="backup"}', values: '1x200' },
    ],
    evalTime: '110m',
    alerts: [],
  },
  {
    rule: 'CronJobStale',
    outcome: 'clears',

    // the run due at 120m is missed, so the job is late from 130m, until a run succeeds at 150m
    behaviour: 'clears once a late run succeeds',
    series: [
      { series: 'kube_cronjob_created{namespace="pepys", cronjob="backup"}', values: '0x200' },
      {
        series: 'kube_cronjob_status_last_schedule_time{namespace="pepys", cronjob="backup"}',
        values: '3600x149 9000x50',
      },
      {
        series: 'kube_cronjob_status_last_successful_time{namespace="pepys", cronjob="backup"}',
        values: '3600x149 9000x50',
      },
      {
        series: 'kube_cronjob_next_schedule_time{namespace="pepys", cronjob="backup"}',
        values: '7200x149 10800x50',
      },
      { series: 'kube_cronjob_spec_suspend{namespace="pepys", cronjob="backup"}', values: '0x200' },
    ],
    evalTime: '155m',
    alerts: [],
  },

  {
    rule: 'WorkloadUnavailable',
    outcome: 'fires',
    behaviour: 'reports a sustained replica shortage when a nixie replica still serves',
    series: [
      {
        series: 'kube_statefulset_replicas{namespace="nixie", statefulset="nixie"}',
        values: '2x30',
      },
      {
        series: 'kube_statefulset_status_replicas_ready{namespace="nixie", statefulset="nixie"}',
        values: '1x30',
      },
      {
        series: 'probe_success{target="nixie-availability"}',
        values: '1 stale _ _ _ _ 1 stale _ _ _ _ 1 stale _ _ _ _ 1 stale _ _ _ _',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: { namespace: 'nixie', statefulset: 'nixie', workload: 'nixie', ...cloud },
        annotations: { summary: 'nixie/nixie has 1 fewer ready replica(s) than it wants' },
      },
    ],
  },
  {
    rule: 'WorkloadUnavailable',
    outcome: 'clears',
    behaviour: 'leaves an outage of the nixie StatefulSet to its failing readiness probe',
    series: [
      {
        series: 'kube_statefulset_replicas{namespace="nixie", statefulset="nixie"}',
        values: '1x30',
      },
      {
        series: 'kube_statefulset_status_replicas_ready{namespace="nixie", statefulset="nixie"}',
        values: '0x30',
      },
      { series: 'probe_success{target="nixie-availability"}', values: '0x30' },
    ],
    evalTime: '20m',
    alerts: [],
  },
  {
    rule: 'WorkloadUnavailable',
    outcome: 'clears',
    behaviour: 'leaves a missing probe to NixieUnavailable too',
    series: [
      {
        series: 'kube_statefulset_replicas{namespace="nixie", statefulset="nixie"}',
        values: '1x30',
      },
      {
        series: 'kube_statefulset_status_replicas_ready{namespace="nixie", statefulset="nixie"}',
        values: '0x30',
      },
    ],
    evalTime: '20m',
    alerts: [],
  },
  {
    rule: 'WorkloadUnavailable',
    outcome: 'fires',
    behaviour: 'fires when a Deployment has had fewer ready replicas than it wants for 15 minutes',
    series: [
      {
        series: 'kube_deployment_spec_replicas{namespace="nixie", deployment="web"}',
        values: '2x30',
      },
      {
        series: 'kube_deployment_status_replicas_ready{namespace="nixie", deployment="web"}',
        values: '1x30',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: { namespace: 'nixie', deployment: 'web', workload: 'web', ...cloud },
        annotations: { summary: 'nixie/web has 1 fewer ready replica(s) than it wants' },
      },
    ],
  },
  {
    rule: 'WorkloadUnavailable',
    outcome: 'fires',
    behaviour: 'fires when a StatefulSet has had no ready replica for 15 minutes',
    series: [
      {
        series: 'probe_success{target="nixie-availability"}',
        values: '0x30',
      },
      {
        series: 'kube_statefulset_replicas{namespace="boxxy", statefulset="boxxy"}',
        values: '1x30',
      },
      {
        series: 'kube_statefulset_status_replicas_ready{namespace="boxxy", statefulset="boxxy"}',
        values: '0x30',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: { namespace: 'boxxy', statefulset: 'boxxy', workload: 'boxxy', ...cloud },
        annotations: { summary: 'boxxy/boxxy has 1 fewer ready replica(s) than it wants' },
      },
    ],
  },
  {
    rule: 'WorkloadUnavailable',
    outcome: 'clears',
    behaviour: 'stays quiet while every replica is ready',
    series: [
      {
        series: 'kube_deployment_spec_replicas{namespace="nixie", deployment="web"}',
        values: '2x30',
      },
      {
        series: 'kube_deployment_status_replicas_ready{namespace="nixie", deployment="web"}',
        values: '2x30',
      },
    ],
    evalTime: '20m',
    alerts: [],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'fires',
    behaviour: 'keeps the two root pools separate when only home has less than ten percent free',
    series: [
      {
        series: 'home_pool_avail_bytes{host="geoffcloud-home",volume="ZFS pool rpool"}',
        values: '5x40',
      },
      {
        series: 'home_pool_size_bytes{host="geoffcloud-home",volume="ZFS pool rpool"}',
        values: '100x40',
      },
      {
        series: 'node_filesystem_avail_bytes{job="node-exporter",fstype="zfs",device="rpool/root"}',
        values: '95000000000x40',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: {
          host: 'geoffcloud-home',
          volume: 'ZFS pool rpool',
          acts: 'agent',
          repo: 'zgeoff/cloud',
        },
        annotations: {
          summary:
            'ZFS pool rpool on geoffcloud-home is 95% full, and has under 10% free or fills within 2 days',
        },
      },
    ],
  },
  ...volumeRuleCases,

  {
    rule: 'CertificateExpiresSoon',
    outcome: 'fires',
    behaviour: "fires when the kubelet's client certificate has 10 days left",
    series: [
      {
        series: 'kubelet_certificate_manager_client_ttl_seconds{job="kubelet", instance="node"}',
        values: '864000x20',
      },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: { job: 'kubelet', certificate: 'kubelet client', ...cloud },
        annotations: { summary: 'the kubelet client certificate expires in 10d 0h 0m 0s' },
      },
    ],
  },
  {
    rule: 'CertificateExpiresSoon',
    outcome: 'fires',
    behaviour: "fires when the kubelet's server certificate has 10 days left",
    series: [
      {
        series: 'kubelet_certificate_manager_server_ttl_seconds{job="kubelet", instance="node"}',
        values: '864000x20',
      },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: { job: 'kubelet', certificate: 'kubelet server', ...cloud },
        annotations: { summary: 'the kubelet server certificate expires in 10d 0h 0m 0s' },
      },
    ],
  },

  // every client certificate the API server sees expires in 7 to 14 days
  {
    rule: 'CertificateExpiresSoon',
    outcome: 'fires',
    behaviour: 'fires when the API server sees client certificates with under 14 days left',
    series: [
      {
        series:
          'apiserver_client_certificate_expiration_seconds_bucket{job="apiserver", le="604800"}',
        values: '0x20',
      },
      {
        series:
          'apiserver_client_certificate_expiration_seconds_bucket{job="apiserver", le="1209600"}',
        values: '0+10x20',
      },
      {
        series:
          'apiserver_client_certificate_expiration_seconds_bucket{job="apiserver", le="+Inf"}',
        values: '0+10x20',
      },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: { job: 'apiserver', certificate: 'apiserver client', ...cloud },
        annotations: { summary: 'the apiserver client certificate expires in 7d 1h 40m 48s' },
      },
    ],
  },
  {
    rule: 'CertificateExpiresSoon',
    outcome: 'clears',
    behaviour: 'stays quiet while each certificate has 30 days left',
    series: [
      {
        series: 'kubelet_certificate_manager_client_ttl_seconds{job="kubelet", instance="node"}',
        values: '2592000x20',
      },
      {
        series: 'kubelet_certificate_manager_server_ttl_seconds{job="kubelet", instance="node"}',
        values: '2592000x20',
      },
    ],
    evalTime: '10m',
    alerts: [],
  },
];
