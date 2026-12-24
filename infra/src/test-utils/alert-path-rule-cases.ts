import type { GrafanaRuleCase } from './types.ts';

const prometheusSeries = 'job="kube-prometheus-stack-prometheus", instance="10.42.0.9:9090"';

// The promtool cases of the alert-path rules. Heartbeat never clears, and PrometheusUnreachable
// fires on a failed query, which promtool can't make, so it has none.
export const alertPathRuleCases: readonly GrafanaRuleCase[] = [
  {
    rule: 'Heartbeat',
    outcome: 'fires',
    behaviour: "fires always, with the newest node-exporter sample's time in scrapedAt",
    series: [{ series: 'up{job="node-exporter", instance="geoffcloud"}', values: '1x10' }],
    evalTime: '5m',
    alerts: [
      {
        labels: {},
        annotations: {
          summary: 'the alert path is alive; the newest node-exporter sample is in scrapedAt',
          scrapedAt: '300',
        },
      },
    ],
  },

  {
    rule: 'Heartbeat',
    outcome: 'fires',
    behaviour:
      "keeps the last successful node-exporter scrape's time in scrapedAt while scrapes fail",

    // scrapes every 50 seconds, off the minute grid, so the last success is at 100 seconds
    interval: '50s',
    series: [{ series: 'up{job="node-exporter", instance="geoffcloud"}', values: '1x2 0x8' }],
    evalTime: '5m',
    alerts: [
      {
        labels: {},
        annotations: {
          summary: 'the alert path is alive; the newest node-exporter sample is in scrapedAt',
          scrapedAt: '100',
        },
      },
    ],
  },

  {
    rule: 'PrometheusUnhealthy',
    outcome: 'fires',
    behaviour: 'fires when Prometheus fails rule evaluations for 10 minutes',
    series: [
      {
        series: `prometheus_rule_evaluation_failures_total{${prometheusSeries}, rule_group="a"}`,
        values: '0+1x30',
      },
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '0+1000x30',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: { job: 'kube-prometheus-stack-prometheus', problem: 'rule evaluations failing' },
        annotations: { summary: 'Prometheus reports rule evaluations failing' },
      },
    ],
  },
  {
    rule: 'PrometheusUnhealthy',
    outcome: 'fires',
    behaviour: 'fires when Prometheus ingests no samples for 10 minutes',
    series: [
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '5000x30',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: { job: 'kube-prometheus-stack-prometheus', problem: 'no samples ingested' },
        annotations: { summary: 'Prometheus reports no samples ingested' },
      },
    ],
  },
  {
    rule: 'PrometheusUnhealthy',
    outcome: 'clears',
    behaviour: 'stays quiet while Prometheus ingests and evaluates without failures',
    series: [
      {
        series: `prometheus_rule_evaluation_failures_total{${prometheusSeries}, rule_group="a"}`,
        values: '2x30',
      },
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '0+1000x30',
      },
      { series: `prometheus_tsdb_compactions_failed_total{${prometheusSeries}}`, values: '0x30' },
    ],
    evalTime: '20m',
    alerts: [],
  },

  {
    rule: 'BoxxyDown',
    outcome: 'fires',
    behaviour: "fires when boxxy's StatefulSet is gone",
    series: [
      {
        series: 'kube_statefulset_status_replicas_ready{namespace="nixie", statefulset="nixie"}',
        values: '1x20',
      },
    ],
    evalTime: '6m',
    alerts: [
      { labels: {}, annotations: { summary: 'boxxy has had no ready replica for 5 minutes' } },
    ],
  },
  {
    rule: 'BoxxyDown',
    outcome: 'clears',
    behaviour: 'stays quiet while boxxy has a ready replica',
    series: [
      {
        series: 'kube_statefulset_status_replicas_ready{namespace="boxxy", statefulset="boxxy"}',
        values: '1x20',
      },
    ],
    evalTime: '6m',
    alerts: [],
  },
];
