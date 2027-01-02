import type { GrafanaRuleCase } from './types.ts';

const cloud = { acts: 'agent', repo: 'zgeoff/cloud' };
const prometheusSeries = 'job="kube-prometheus-stack-prometheus", instance="10.42.0.9:9090"';

// TargetDown fires for a required job or cloudflared with no target, so each of its cases that
// tests something else holds them up
const homeExporterUp = {
  series: 'up{job="node-exporter", host="geoffcloud-home"}',
  values: '1x20',
};

const nodeExporterUp = {
  series: 'up{job="node-exporter", instance="10.0.0.1:9100"}',
  values: '1x20',
};

const kubeStateMetricsUp = {
  series: 'up{job="kube-state-metrics", instance="10.42.0.7:8080"}',
  values: '1x20',
};

const cloudflaredAUp = {
  series:
    'up{job="observability/cloudflared", namespace="ingress", pod="cloudflared-a", instance="10.42.0.5:2000"}',
  values: '1x20',
};

const cloudflaredBUp = {
  series:
    'up{job="observability/cloudflared", namespace="ingress", pod="cloudflared-b", instance="10.42.0.6:2000"}',
  values: '1x20',
};

const requiredUp = [
  homeExporterUp,
  nodeExporterUp,
  kubeStateMetricsUp,
  cloudflaredAUp,
  cloudflaredBUp,
];

// The promtool cases of the cluster rules that watch OOM kills, cloudflared and the scrape targets.
export const clusterTargetRuleCases: readonly GrafanaRuleCase[] = [
  {
    rule: 'TargetDown',
    outcome: 'fires',
    behaviour: 'reports a missing home target even while the cluster exporter answers',
    series: [nodeExporterUp, kubeStateMetricsUp, cloudflaredAUp, cloudflaredBUp],
    evalTime: '10m',
    alerts: [
      {
        labels: { job: 'node-exporter', host: 'geoffcloud-home', ...cloud },
        annotations: {
          summary: 'scrape job node-exporter on geoffcloud-home has 1 target(s) down or missing',
        },
      },
    ],
  },

  // pepys-0's app container is OOM-killed once, at 30 minutes, in kube-state-metrics' 30s scrapes
  {
    rule: 'ContainerOOMKilled',
    outcome: 'fires',
    behaviour: 'fires for the workload within the day after a container is OOM-killed',
    interval: '30s',
    series: [
      {
        series:
          'kube_pod_container_status_restarts_total{namespace="pepys", pod="pepys-0", container="app"}',
        values: '0x59 1x200',
      },
      {
        series:
          'kube_pod_container_status_last_terminated_reason{namespace="pepys", pod="pepys-0", container="app", reason="OOMKilled"}',
        values: '1x260',
      },
      {
        series:
          'namespace_workload_pod:kube_pod_owner:relabel{namespace="pepys", pod="pepys-0", workload="pepys", workload_type="statefulset"}',
        values: '1x260',
      },
    ],
    evalTime: '2h',
    alerts: [
      {
        labels: { namespace: 'pepys', workload: 'pepys', ...cloud },
        annotations: {
          summary: '1 container(s) of pepys/pepys were OOM-killed in the last 24 hours',
        },
      },
    ],
  },

  // pepys-0's app container is OOM-killed at 31 minutes, then fails again in the next scrape, whose
  // reason replaces OOMKilled 30s later
  {
    rule: 'ContainerOOMKilled',
    outcome: 'fires',
    behaviour: 'fires when the next scrape replaces the OOMKilled reason with a later termination',
    interval: '30s',
    series: [
      {
        series:
          'kube_pod_container_status_restarts_total{namespace="pepys", pod="pepys-0", container="app"}',
        values: '0x61 1 2x200',
      },
      {
        series:
          'kube_pod_container_status_last_terminated_reason{namespace="pepys", pod="pepys-0", container="app", reason="OOMKilled"}',
        values: '_x62 1 stale',
      },
      {
        series:
          'kube_pod_container_status_last_terminated_reason{namespace="pepys", pod="pepys-0", container="app", reason="Error"}',
        values: '_x63 1x200',
      },
      {
        series:
          'namespace_workload_pod:kube_pod_owner:relabel{namespace="pepys", pod="pepys-0", workload="pepys", workload_type="statefulset"}',
        values: '1x265',
      },
    ],
    evalTime: '2h',
    alerts: [
      {
        labels: { namespace: 'pepys', workload: 'pepys', ...cloud },
        annotations: {
          summary: '1 container(s) of pepys/pepys were OOM-killed in the last 24 hours',
        },
      },
    ],
  },

  // the kill at 30 minutes sits in the oldest of the day's 6h windows by 18h20m
  {
    rule: 'ContainerOOMKilled',
    outcome: 'fires',
    behaviour: 'still fires 18 hours after the kill, three windows back',
    interval: '30s',
    series: [
      {
        series:
          'kube_pod_container_status_restarts_total{namespace="pepys", pod="pepys-0", container="app"}',
        values: '0x59 1x2200',
      },
      {
        series:
          'kube_pod_container_status_last_terminated_reason{namespace="pepys", pod="pepys-0", container="app", reason="OOMKilled"}',
        values: '1x2260',
      },
      {
        series:
          'namespace_workload_pod:kube_pod_owner:relabel{namespace="pepys", pod="pepys-0", workload="pepys", workload_type="statefulset"}',
        values: '1x2260',
      },
    ],
    evalTime: '18h20m',
    alerts: [
      {
        labels: { namespace: 'pepys', workload: 'pepys', ...cloud },
        annotations: {
          summary: '1 container(s) of pepys/pepys were OOM-killed in the last 24 hours',
        },
      },
    ],
  },

  // Jittered scrapes at 30m31s and 30m59s put the OOMKilled reason and the Error that replaces it
  // between two 30s steps; the samples sit on a 1s grid, so only those two scrapes carry a reason
  {
    rule: 'ContainerOOMKilled',
    outcome: 'fires',
    behaviour: 'fires when jitter puts the OOM scrape and its replacement within 30 seconds',
    interval: '1s',
    series: [
      {
        series:
          'kube_pod_container_status_restarts_total{namespace="pepys", pod="pepys-0", container="app"}',
        values: '0x1830 1x27 2x6000',
      },
      {
        series:
          'kube_pod_container_status_last_terminated_reason{namespace="pepys", pod="pepys-0", container="app", reason="OOMKilled"}',
        values: '_x1831 1 _x27 stale',
      },
      {
        series:
          'kube_pod_container_status_last_terminated_reason{namespace="pepys", pod="pepys-0", container="app", reason="Error"}',
        values: '_x1859 1x6000',
      },
      {
        series:
          'namespace_workload_pod:kube_pod_owner:relabel{namespace="pepys", pod="pepys-0", workload="pepys", workload_type="statefulset"}',
        values: '1x7900',
      },
    ],
    evalTime: '2h',
    alerts: [
      {
        labels: { namespace: 'pepys', workload: 'pepys', ...cloud },
        annotations: {
          summary: '1 container(s) of pepys/pepys were OOM-killed in the last 24 hours',
        },
      },
    ],
  },
  {
    rule: 'ContainerOOMKilled',
    outcome: 'clears',
    behaviour: 'clears a day after the last OOM kill',
    interval: '30s',
    series: [
      {
        series:
          'kube_pod_container_status_restarts_total{namespace="pepys", pod="pepys-0", container="app"}',
        values: '0x59 1x3100',
      },
      {
        series:
          'kube_pod_container_status_last_terminated_reason{namespace="pepys", pod="pepys-0", container="app", reason="OOMKilled"}',
        values: '1x3160',
      },
      {
        series:
          'namespace_workload_pod:kube_pod_owner:relabel{namespace="pepys", pod="pepys-0", workload="pepys", workload_type="statefulset"}',
        values: '1x3160',
      },
    ],
    evalTime: '26h',
    alerts: [],
  },

  // pepys-0's app container was OOM-killed before 60 minutes, then restarts at 60 minutes with an
  // Error reason, which replaces the older OOMKilled in the same scrape
  {
    rule: 'ContainerOOMKilled',
    outcome: 'clears',
    behaviour: 'stays quiet when an earlier OOM reason precedes a fresh non-OOM restart',
    interval: '30s',
    series: [
      {
        series:
          'kube_pod_container_status_restarts_total{namespace="pepys", pod="pepys-0", container="app"}',
        values: '0x119 1x40',
      },
      {
        series:
          'kube_pod_container_status_last_terminated_reason{namespace="pepys", pod="pepys-0", container="app", reason="OOMKilled"}',
        values: '1x119 stale',
      },
      {
        series:
          'kube_pod_container_status_last_terminated_reason{namespace="pepys", pod="pepys-0", container="app", reason="Error"}',
        values: '_x120 1x40',
      },
      {
        series:
          'namespace_workload_pod:kube_pod_owner:relabel{namespace="pepys", pod="pepys-0", workload="pepys", workload_type="statefulset"}',
        values: '1x160',
      },
    ],
    evalTime: '70m',
    alerts: [],
  },

  {
    rule: 'CloudflaredNoConnections',
    outcome: 'fires',
    behaviour: 'fires when the running cloudflared pods hold no tunnel connection',
    series: [
      {
        series: 'cloudflared_tunnel_ha_connections{namespace="ingress", pod="cloudflared-a"}',
        values: '0x20',
      },
      {
        series: 'up{job="observability/cloudflared", namespace="ingress", pod="cloudflared-a"}',
        values: '1x20',
      },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: { summary: 'cloudflared holds 0 tunnel connections to Cloudflare' },
      },
    ],
  },
  {
    rule: 'CloudflaredNoConnections',
    outcome: 'fires',
    behaviour: 'fires when no cloudflared pod is scraped, whatever connections it last reported',
    series: [
      {
        series: 'cloudflared_tunnel_ha_connections{namespace="ingress", pod="cloudflared-a"}',
        values: '4x20',
      },
      {
        series: 'up{job="observability/cloudflared", namespace="ingress", pod="cloudflared-a"}',
        values: '0x20',
      },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: { summary: 'cloudflared holds 0 tunnel connections to Cloudflare' },
      },
    ],
  },
  {
    rule: 'CloudflaredNoConnections',
    outcome: 'clears',
    behaviour: 'stays quiet while a cloudflared pod holds connections',
    series: [
      {
        series: 'cloudflared_tunnel_ha_connections{namespace="ingress", pod="cloudflared-a"}',
        values: '4x20',
      },
      {
        series: 'up{job="observability/cloudflared", namespace="ingress", pod="cloudflared-a"}',
        values: '1x20',
      },
    ],
    evalTime: '10m',
    alerts: [],
  },

  {
    rule: 'TargetDown',
    outcome: 'fires',
    behaviour: 'fires for a target that fails its scrape',
    series: [
      ...requiredUp,
      { series: 'up{job="coredns", instance="10.42.0.4:9153"}', values: '0x20' },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: { job: 'coredns', instance: '10.42.0.4:9153', ...cloud },
        annotations: { summary: 'scrape job coredns has 1 target(s) down or missing' },
      },
    ],
  },
  {
    rule: 'TargetDown',
    outcome: 'fires',
    behaviour: 'fires for a scrape job whose targets have all disappeared',
    series: [
      ...requiredUp,
      {
        series: `prometheus_target_scrape_pool_targets{${prometheusSeries}, scrape_job="serviceMonitor/observability/kube-prometheus-stack-coredns/0"}`,
        values: '0x20',
      },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: {
          job: 'serviceMonitor/observability/kube-prometheus-stack-coredns/0',
          instance: '10.42.0.9:9090',
          scrape_job: 'serviceMonitor/observability/kube-prometheus-stack-coredns/0',
          ...cloud,
        },
        annotations: {
          summary:
            'scrape job serviceMonitor/observability/kube-prometheus-stack-coredns/0 has 1 target(s) down or missing',
        },
      },
    ],
  },
  {
    rule: 'TargetDown',
    outcome: 'fires',
    behaviour: 'fires when one cloudflared pod disappears while its peer stays up',
    series: [homeExporterUp, nodeExporterUp, kubeStateMetricsUp, cloudflaredAUp],
    evalTime: '10m',
    alerts: [
      {
        labels: { job: 'observability/cloudflared', ...cloud },
        annotations: {
          summary: 'scrape job observability/cloudflared has 1 target(s) down or missing',
        },
      },
    ],
  },
  {
    rule: 'TargetDown',
    outcome: 'clears',
    behaviour: 'clears once a failed target is up again and every pool has targets',
    series: [
      ...requiredUp,
      { series: 'up{job="coredns", instance="10.42.0.4:9153"}', values: '0x10 1x10' },
      {
        series: `prometheus_target_scrape_pool_targets{${prometheusSeries}, scrape_job="podMonitor/observability/cloudflared/0"}`,
        values: '2x20',
      },
    ],
    evalTime: '20m',
    alerts: [],
  },
  {
    rule: 'TargetDown',
    outcome: 'fires',
    behaviour: 'fires for a required job whose scrape pool is gone',
    series: [homeExporterUp, kubeStateMetricsUp, cloudflaredAUp, cloudflaredBUp],
    evalTime: '10m',
    alerts: [
      {
        labels: { job: 'node-exporter', ...cloud },
        annotations: { summary: 'scrape job node-exporter has 1 target(s) down or missing' },
      },
    ],
  },
  {
    rule: 'TargetDown',
    outcome: 'fires',
    behaviour: 'fires once for cloudflared when both its pods and its pool are gone',
    series: [homeExporterUp, nodeExporterUp, kubeStateMetricsUp],
    evalTime: '10m',
    alerts: [
      {
        labels: { job: 'cloudflared', namespace: 'ingress', ...cloud },
        annotations: { summary: 'scrape job cloudflared has 2 target(s) down or missing' },
      },
    ],
  },

  {
    rule: 'PrometheusScrapeSampleLimitHit',
    outcome: 'fires',
    behaviour: 'fires while scrapes keep passing their sample limit',
    series: [
      {
        series: `prometheus_target_scrapes_exceeded_sample_limit_total{${prometheusSeries}}`,
        values: '0+1x30',
      },
    ],
    evalTime: '15m',
    alerts: [
      {
        labels: { job: 'kube-prometheus-stack-prometheus', instance: '10.42.0.9:9090', ...cloud },
        annotations: { summary: '5 scrapes passed their sample limit in the last 5 minutes' },
      },
    ],
  },
  {
    rule: 'PrometheusScrapeSampleLimitHit',
    outcome: 'fires',
    behaviour: 'fires at once when a single scrape passes its sample limit',
    series: [
      {
        series: `prometheus_target_scrapes_exceeded_sample_limit_total{${prometheusSeries}}`,
        values: '0x5 1x30',
      },
    ],
    evalTime: '7m',
    alerts: [
      {
        labels: { job: 'kube-prometheus-stack-prometheus', instance: '10.42.0.9:9090', ...cloud },
        annotations: { summary: '1 scrapes passed their sample limit in the last 5 minutes' },
      },
    ],
  },
  {
    rule: 'PrometheusScrapeSampleLimitHit',
    outcome: 'clears',
    behaviour: 'stays quiet while no scrape passes its limit',
    series: [
      {
        series: `prometheus_target_scrapes_exceeded_sample_limit_total{${prometheusSeries}}`,
        values: '3x30',
      },
    ],
    evalTime: '15m',
    alerts: [],
  },
];
