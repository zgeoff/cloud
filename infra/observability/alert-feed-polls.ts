// The hq alert feed's poll line, which boxxy's server writes to stderr as one JSON log entry after
// each read of Grafana that succeeds, as hq's plug-ins doc gives it: `alert feed: read Grafana, <n>
// agent alerts firing`. The cluster's Alloy counts it, so a rule can tell when the feed stops.
export const alertFeedPolls = {
  // the message's start, which no other line of the feed shares
  linePrefix: 'alert feed: read Grafana, ',

  // the counter's name in Alloy's config; loki.process names the metric with the prefix
  // loki_process_custom_
  counter: 'boxxy_alert_feed_polls_total',
} as const;

export const alertFeedPollMetric = `loki_process_custom_${alertFeedPolls.counter}`;
