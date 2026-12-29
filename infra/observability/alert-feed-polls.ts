// The hq alert feed's poll line, which boxxy's server writes to stderr as one JSON log entry after
// each read of Grafana that succeeds, as hq's plug-ins doc gives it: `alert feed: read Grafana, <n>
// agent alerts firing`. The cluster's Alloy counts it, and AlertFeedStale reads the count.
export const alertFeedPolls = {
  // the message's start, which no other line of the feed shares
  linePrefix: 'alert feed: read Grafana, ',

  // the name the counter is given in Alloy's config
  counter: 'boxxy_alert_feed_polls_total',

  // loki.process gives every metric it makes this prefix
  metric: 'loki_process_custom_boxxy_alert_feed_polls_total',
} as const;
