import type { GrafanaRuleCase } from './types.ts';

const cloud = { acts: 'agent', repo: 'zgeoff/cloud' };
const prometheusSeries = 'job="kube-prometheus-stack-prometheus", instance="10.42.0.9:9090"';

// The promtool cases of the cluster rules that watch OOM kills, cloudflared and the scrape targets.
export const clusterTargetRuleCases: readonly GrafanaRuleCase[] = [
  // pepys-0's app container is OOM-killed once, at 30 to 35 minutes
  {
    rule: 'ContainerOOMKilled',
    outcome: 'fires',
    behaviour: 'fires for the workload within the day after a container is OOM-killed',
    interval: '5m',
    series: [
      {
        series:
          'kube_pod_container_status_restarts_total{namespace="pepys", pod="pepys-0", container="app"}',
        values: '0x6 1x400',
      },
      {
        series:
          'kube_pod_container_status_last_terminated_reason{namespace="pepys", pod="pepys-0", container="app", reason="OOMKilled"}',
        values: '1x406',
      },
      {
        series:
          'namespace_workload_pod:kube_pod_owner:relabel{namespace="pepys", pod="pepys-0", workload="pepys", workload_type="statefulset"}',
        values: '1x406',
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
    interval: '5m',
    series: [
      {
        series:
          'kube_pod_container_status_restarts_total{namespace="pepys", pod="pepys-0", container="app"}',
        values: '0x6 1x400',
      },
      {
        series:
          'kube_pod_container_status_last_terminated_reason{namespace="pepys", pod="pepys-0", container="app", reason="OOMKilled"}',
        values: '1x406',
      },
      {
        series:
          'namespace_workload_pod:kube_pod_owner:relabel{namespace="pepys", pod="pepys-0", workload="pepys", workload_type="statefulset"}',
        values: '1x406',
      },
    ],
    evalTime: '26h',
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
    series: [{ series: 'up{job="coredns", instance="10.42.0.4:9153"}', values: '0x20' }],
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
    series: [
      {
        series:
          'up{job="observability/cloudflared", namespace="ingress", pod="cloudflared-a", instance="10.42.0.5:2000"}',
        values: '1x20',
      },
    ],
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
    behaviour: 'stays quiet while both cloudflared pods are up and every pool has targets',
    series: [
      {
        series:
          'up{job="observability/cloudflared", namespace="ingress", pod="cloudflared-a", instance="10.42.0.5:2000"}',
        values: '1x20',
      },
      {
        series:
          'up{job="observability/cloudflared", namespace="ingress", pod="cloudflared-b", instance="10.42.0.6:2000"}',
        values: '1x20',
      },
      {
        series: `prometheus_target_scrape_pool_targets{${prometheusSeries}, scrape_job="podMonitor/observability/cloudflared/0"}`,
        values: '2x20',
      },
    ],
    evalTime: '10m',
    alerts: [],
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
