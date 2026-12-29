import { alertFeedPollMetric } from '../../observability/alert-feed-polls.ts';
import { boxxyNames } from '../../shared/boxxy-names.ts';
import type { GrafanaRuleCase } from './types.ts';

const prometheusSeries = 'job="kube-prometheus-stack-prometheus", instance="10.42.0.9:9090"';
const kubeStateMetricsUp = 'up{job="kube-state-metrics", instance="10.42.0.7:8080"}';
const alertFeedPolls = `${alertFeedPollMetric}{job="alloy", instance="10.42.0.11:12345"}`;
const boxxyReady = `kube_statefulset_status_replicas_ready{namespace="${boxxyNames.namespace}", statefulset="${boxxyNames.statefulSet}"}`;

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
    outcome: 'fires',
    behaviour: 'fires when Prometheus stops scraping itself and its samples series goes missing',
    series: [
      {
        series: `prometheus_rule_evaluation_failures_total{${prometheusSeries}, rule_group="a"}`,
        values: '0x30',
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
    outcome: 'fires',
    behaviour: 'fires when a compaction fails',
    series: [
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '0+1000x40',
      },
      {
        series: `prometheus_tsdb_compactions_failed_total{${prometheusSeries}}`,
        values: '0x10 1x30',
      },
    ],
    evalTime: '25m',
    alerts: [
      {
        labels: { job: 'kube-prometheus-stack-prometheus', problem: 'compactions failing' },
        annotations: { summary: 'Prometheus reports compactions failing' },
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
    behaviour: "fires when boxxy's StatefulSet is gone while kube-state-metrics is up",
    series: [
      { series: kubeStateMetricsUp, values: '1x20' },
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
    outcome: 'fires',
    behaviour: "fires when boxxy's StatefulSet has no ready replica",
    series: [
      { series: kubeStateMetricsUp, values: '1x20' },
      { series: boxxyReady, values: '0x20' },
    ],
    evalTime: '6m',
    alerts: [
      { labels: {}, annotations: { summary: 'boxxy has had no ready replica for 5 minutes' } },
    ],
  },
  {
    rule: 'BoxxyDown',
    outcome: 'clears',
    behaviour: 'stays quiet while kube-state-metrics is down, which TargetDown reports',
    series: [{ series: kubeStateMetricsUp, values: '0x20' }],
    evalTime: '6m',
    alerts: [],
  },
  {
    rule: 'BoxxyDown',
    outcome: 'clears',
    behaviour: 'stays quiet while boxxy has a ready replica',
    series: [
      { series: kubeStateMetricsUp, values: '1x20' },
      { series: boxxyReady, values: '1x20' },
    ],
    evalTime: '6m',
    alerts: [],
  },

  {
    rule: 'AlertFeedStale',
    outcome: 'fires',
    behaviour: 'fires ten minutes after the last poll on the scrape grid',
    series: [{ series: alertFeedPolls, values: '0+1x10 10x20' }],
    evalTime: '20m',
    alerts: [
      {
        labels: {},
        annotations: {
          summary:
            "boxxy's alert feed has not recorded a successful Grafana poll for about 10 minutes",
        },
      },
    ],
  },
  {
    rule: 'AlertFeedStale',
    outcome: 'clears',
    behaviour: 'stays quiet while the poll count has stood still for nine minutes',
    series: [{ series: alertFeedPolls, values: '0+1x10 10x20' }],
    evalTime: '19m',
    alerts: [],
  },
  {
    rule: 'AlertFeedStale',
    outcome: 'fires',
    behaviour: 'fires when a reload removes the series and polling does not resume',
    series: [{ series: alertFeedPolls, values: '0+1x10 stale _x20' }],
    evalTime: '20m',
    alerts: [
      {
        labels: {},
        annotations: {
          summary:
            "boxxy's alert feed has not recorded a successful Grafana poll for about 10 minutes",
        },
      },
    ],
  },
  {
    rule: 'AlertFeedStale',
    outcome: 'clears',
    behaviour: 'stays quiet while polls resume after a boxxy restart',
    series: [{ series: alertFeedPolls, values: '0+1x10 10x3 11+1x10' }],
    evalTime: '21m',
    alerts: [],
  },
  {
    rule: 'AlertFeedStale',
    outcome: 'clears',
    behaviour: 'stays quiet while counters return after an Alloy restart',
    series: [
      { series: alertFeedPolls, values: '0+1x10 stale _x10' },
      {
        series: `${alertFeedPollMetric}{job="alloy", instance="10.42.0.12:12345"}`,
        values: '_x14 1+1x10',
      },
    ],
    evalTime: '19m',
    alerts: [],
  },
  {
    rule: 'AlertFeedStale',
    outcome: 'clears',
    behaviour: 'stays quiet when the counter starts over after an Alloy config reload',
    series: [{ series: alertFeedPolls, values: '0+1x10 stale _x2 1+1x10' }],
    evalTime: '19m',
    alerts: [],
  },
  {
    rule: 'AlertFeedStale',
    outcome: 'clears',
    behaviour: 'clears after a successful poll increments the counter again',
    series: [{ series: alertFeedPolls, values: '0+1x10 10x15 11+1x10' }],
    evalTime: '27m',
    alerts: [],
  },

  {
    rule: 'AlertUnclaimed',
    outcome: 'fires',
    behaviour: "fires when an alert path condition holds while the PC's atc daemon is unreachable",
    series: [
      { series: alertFeedPolls, values: '0+1x60' },
      {
        series: `prometheus_rule_evaluation_failures_total{${prometheusSeries}, rule_group="a"}`,
        values: '0+1x60',
      },
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '0+1000x60',
      },
    ],
    evalTime: '40m',
    alerts: [
      {
        labels: {},
        annotations: {
          summary:
            "1 alert path conditions hold while the PC's atc daemon is unreachable, so Stu can't hear of them",
        },
      },
    ],
  },
  {
    rule: 'AlertUnclaimed',
    outcome: 'clears',
    behaviour: "stays quiet while the PC's atc daemon answers its probe",
    series: [
      { series: alertFeedPolls, values: '0+1x60' },
      {
        series: `prometheus_rule_evaluation_failures_total{${prometheusSeries}, rule_group="a"}`,
        values: '0+1x60',
      },
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '0+1000x60',
      },
      { series: 'probe_success{target="atc-daemon-home-pc"}', values: '1x60' },
    ],
    evalTime: '40m',
    alerts: [],
  },
  {
    rule: 'AlertUnclaimed',
    outcome: 'clears',
    behaviour: "stays quiet until 30 minutes pass since the PC's atc daemon last answered",
    series: [
      { series: alertFeedPolls, values: '0+1x60' },
      {
        series: `prometheus_rule_evaluation_failures_total{${prometheusSeries}, rule_group="a"}`,
        values: '0+1x60',
      },
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '0+1000x60',
      },
      { series: 'probe_success{target="atc-daemon-home-pc"}', values: '1x10 0x50' },
    ],
    evalTime: '35m',
    alerts: [],
  },
  {
    rule: 'AlertUnclaimed',
    outcome: 'fires',
    behaviour: "fires once 30 minutes pass since the PC's atc daemon last answered",
    series: [
      { series: alertFeedPolls, values: '0+1x60' },
      {
        series: `prometheus_rule_evaluation_failures_total{${prometheusSeries}, rule_group="a"}`,
        values: '0+1x60',
      },
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '0+1000x60',
      },
      { series: 'probe_success{target="atc-daemon-home-pc"}', values: '1x10 0x50' },
    ],
    evalTime: '45m',
    alerts: [
      {
        labels: {},
        annotations: {
          summary:
            "1 alert path conditions hold while the PC's atc daemon is unreachable, so Stu can't hear of them",
        },
      },
    ],
  },
  {
    rule: 'AlertUnclaimed',
    outcome: 'clears',
    behaviour: 'stays quiet while an alert path condition holds for less than its rule waits',
    series: [
      { series: alertFeedPolls, values: '0+1x60' },
      {
        series: `prometheus_rule_evaluation_failures_total{${prometheusSeries}, rule_group="a"}`,
        values: '0x30 1x30',
      },
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '0+1000x60',
      },
    ],
    evalTime: '40m',
    alerts: [],
  },
  {
    rule: 'AlertUnclaimed',
    outcome: 'clears',
    behaviour:
      'stays quiet while a series that appeared failing has failed for less than its rule waits',
    series: [
      { series: alertFeedPolls, values: '0+1x60' },
      { series: boxxyReady, values: '_x37 0x22' },
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '0+1000x60',
      },
    ],
    evalTime: '40m',
    alerts: [],
  },
  {
    rule: 'AlertUnclaimed',
    outcome: 'fires',
    behaviour: 'fires once a series that appeared failing has failed for as long as its rule waits',
    series: [
      { series: alertFeedPolls, values: '0+1x60' },
      { series: boxxyReady, values: '_x37 0x22' },
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '0+1000x60',
      },
    ],
    evalTime: '46m',
    alerts: [
      {
        labels: {},
        annotations: {
          summary:
            "1 alert path conditions hold while the PC's atc daemon is unreachable, so Stu can't hear of them",
        },
      },
    ],
  },

  {
    rule: 'AlertUnclaimed',
    outcome: 'fires',
    behaviour:
      'counts boxxy being down and missing polls independently while the PC is unreachable',
    series: [
      { series: boxxyReady, values: '0x60' },
      {
        series: `prometheus_tsdb_head_samples_appended_total{${prometheusSeries}}`,
        values: '0+1000x60',
      },
      { series: 'probe_success{target="atc-daemon-home-pc"}', values: '0x60' },
    ],
    evalTime: '40m',
    alerts: [
      {
        labels: {},
        annotations: {
          summary:
            "2 alert path conditions hold while the PC's atc daemon is unreachable, so Stu can't hear of them",
        },
      },
    ],
  },
];
