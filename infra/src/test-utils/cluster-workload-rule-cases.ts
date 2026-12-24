import type { GrafanaRuleCase } from './types.ts';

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
    behaviour: 'fires when a claim has under 10% free',
    series: [
      {
        series:
          'kubelet_volume_stats_available_bytes{namespace="pepys", persistentvolumeclaim="data"}',
        values: '500000000x30',
      },
      {
        series:
          'kubelet_volume_stats_capacity_bytes{namespace="pepys", persistentvolumeclaim="data"}',
        values: '10000000000x30',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: {
          namespace: 'pepys',
          persistentvolumeclaim: 'data',
          volume: 'pepys/data',
          ...cloud,
        },
        annotations: {
          summary: 'pepys/data is 95% full, and under 10% free or full within 4 days',
        },
      },
    ],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'fires',
    behaviour: "fires when a host filesystem would fill within 4 days at the last 6 hours' rate",
    interval: '5m',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/"}',
        values: '50000000000-100000000x100',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/"}',
        values: '100000000000x100',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/"}',
        values: '0x100',
      },
    ],
    evalTime: '8h',
    alerts: [
      {
        labels: {
          job: 'node-exporter',
          device: '/dev/sda1',
          fstype: 'ext4',
          mountpoint: '/',
          volume: '/',
          ...cloud,
        },
        annotations: { summary: '/ is 59.6% full, and under 10% free or full within 4 days' },
      },
    ],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'clears',
    behaviour: 'stays quiet for a claim half free that is not growing',
    series: [
      {
        series:
          'kubelet_volume_stats_available_bytes{namespace="pepys", persistentvolumeclaim="data"}',
        values: '5000000000x30',
      },
      {
        series:
          'kubelet_volume_stats_capacity_bytes{namespace="pepys", persistentvolumeclaim="data"}',
        values: '10000000000x30',
      },
    ],
    evalTime: '20m',
    alerts: [],
  },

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
