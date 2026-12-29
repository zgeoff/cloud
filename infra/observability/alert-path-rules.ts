import { boxxyNames } from '../shared/boxxy-names.ts';
import { alertFeedPolls } from './alert-feed-polls.ts';
import { defineRule } from './define-rule.ts';
import { prometheusJob } from './prometheus-job.ts';
import type { AlertPathRule } from './types.ts';

const prometheus = `job="${prometheusJob}"`;
const boxxyReady = `kube_statefulset_status_replicas_ready{namespace="${boxxyNames.namespace}", statefulset="${boxxyNames.statefulSet}"}`;

// The rules whose fault stops an alert reaching boxxy, and the heartbeat. Only the stu watcher reads
// them, so a fault in boxxy never needs boxxy to deliver it.
export const alertPathRules: readonly AlertPathRule[] = [
  // Grafana renders scrapedAt again at each evaluation, for the stu watcher to check. A failed
  // scrape still writes up = 0, so the query keeps the last successful scrape's time, for an hour.
  // timestamp() of a comparison returns the evaluation time, so it reads the raw selector.
  defineRule({
    name: 'Heartbeat',
    folder: 'alert-path',
    query: [
      'max(max_over_time((timestamp(up{job="node-exporter"})',
      'and on (instance) up{job="node-exporter"} == 1)[1h:1m]))',
    ].join(' '),
    threshold: { op: '>', value: 0 },
    for: '1m',
    noData: 'alerting',
    target: 'Grafana evaluates rules each minute over a fresh node-exporter scrape',
    summary: 'the alert path is alive; the newest node-exporter sample is in scrapedAt',
    impact:
      'None while it fires: it stops firing, or its scrapedAt stops advancing, when the alert path stalls.',
    firstStep: 'None while it fires. Never silence it.',
    dashboard: 'General / Node Exporter / Nodes / CPU',
    clears: 'Never, while the alert path works.',
    scrapedAt: '{{ printf "%.0f" $value }}',
  }),

  // A missing appended-samples series counts as no ingestion, so a Prometheus that stops
  // scraping itself while its queries still succeed fires the rule.
  defineRule({
    name: 'PrometheusUnhealthy',
    folder: 'alert-path',
    query: [
      `label_replace(sum by (job) (increase(prometheus_rule_evaluation_failures_total{${prometheus}}[5m])),`,
      '"problem", "rule evaluations failing", "", "")',
      `or label_replace((sum by (job) (rate(prometheus_tsdb_head_samples_appended_total{${prometheus}}[5m]))`,
      `or label_replace(vector(0), "job", "${prometheusJob}", "", "")) == bool 0,`,
      '"problem", "no samples ingested", "", "")',
      `or label_replace(sum by (job) (increase(prometheus_tsdb_compactions_failed_total{${prometheus}}[3h])),`,
      '"problem", "compactions failing", "", "")',
    ].join(' '),
    threshold: { op: '>', value: 0 },
    for: '10m',
    noData: 'ok',
    target: 'Prometheus evaluates its rules, ingests samples and compacts its blocks',
    summary: 'Prometheus reports {{ $labels.problem }}',
    impact:
      'The metrics every rule reads stop landing or go wrong, so alerts stop reaching agents.',
    firstStep:
      "Read Prometheus's logs for the failing rule, the stopped ingest or the compaction error.",
    dashboard: 'General / Prometheus / Overview / Appended Samples',
    logQuery: '{namespace="observability", pod=~"prometheus-.*"}',
    clears: 'Prometheus reports none of the three for 10 minutes.',
  }),

  // Prometheus fails as a whole in Grafana's query, not in a series, so this rule fires on the
  // query's error and its condition never holds.
  defineRule({
    name: 'PrometheusUnreachable',
    folder: 'alert-path',
    query: 'vector(1)',
    threshold: { op: '<', value: 0 },
    for: '5m',
    noData: 'ok',
    target: "Grafana's queries of Prometheus succeed",
    summary: "Grafana's query of Prometheus has failed for 5 minutes",
    impact: 'Every other rule keeps its last state, so no new alert fires.',
    firstStep: "Check that Prometheus's pod runs, and read Grafana's logs for the query error.",
    dashboard: 'General / Prometheus / Overview / Targets',
    logQuery: '{namespace="observability", pod=~"prometheus-.*|kube-prometheus-stack-grafana-.*"}',
    clears: "Grafana's query of Prometheus succeeds.",
    queryFailure: 'alerting',
  }),

  // A missing StatefulSet reads as 0 ready only while kube-state-metrics is up. Without it, TargetDown
  // fires and this rule has no data.
  defineRule({
    name: 'BoxxyDown',
    folder: 'alert-path',
    query: `max(${boxxyReady}) or (vector(0) and on () max(up{job="kube-state-metrics"}) == 1)`,
    threshold: { op: '<', value: 1 },
    for: '5m',
    noData: 'ok',
    target: "boxxy's StatefulSet keeps a ready replica",
    summary: 'boxxy has had no ready replica for 5 minutes',
    impact: 'No agent alert becomes a boxxy item, and no boxxy work runs.',
    firstStep: "Read boxxy's pod events and its logs.",
    dashboard: 'General / Kubernetes / Compute Resources / Workload / CPU Usage',
    logQuery: '{namespace="boxxy"}',
    clears: 'boxxy has a ready replica.',
    runbook: 'docs/runbooks/boxxy.md',
  }),

  // The feed polls each minute, so 9 minutes with no counted poll and the rule's minute make the
  // 10. A counter that Alloy never made, or lost with its pod, counts as no poll.
  defineRule({
    name: 'AlertFeedStale',
    folder: 'alert-path',
    query: `sum(increase(${alertFeedPolls.metric}[9m])) or vector(0)`,
    threshold: { op: '<', value: 1 },
    for: '1m',
    noData: 'ok',
    target: "the hq alert feed in boxxy's server reads Grafana's alert list every minute",
    summary: "the hq alert feed has logged no read of Grafana's alert list for 10 minutes",
    impact: 'Firing agent alerts file no boxxy item, and cleared alerts leave their items open.',
    firstStep:
      "Read boxxy's logs for the alert feed's outage lines, then check that the cluster's Alloy runs.",
    dashboard: 'General / Kubernetes / Compute Resources / Workload / CPU Usage',
    logQuery: '{namespace="boxxy"} |= "alert feed:"',
    clears: "The hq alert feed logs a read of Grafana's alert list again.",
    runbook: 'docs/runbooks/boxxy.md',
  }),
];
