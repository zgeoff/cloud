import { alertFeedPolls } from './alert-feed-polls.ts';

interface AlertFeedPipelineTimings {
  readonly syncPeriod?: string;
}

// Counts the hq alert feed's poll lines from boxxy's container log files, for AlertFeedStale. The
// server writes each log entry to stderr as one JSON object, so the line filter matches the
// message's start inside it.
export function buildAlertFeedPipeline(
  logPath: string,
  timings: AlertFeedPipelineTimings = {},
): string {
  const syncPeriod = timings.syncPeriod ?? '10s';
  const message = `"message":"${alertFeedPolls.linePrefix}`;

  return `
// the hq alert feed's poll lines, from boxxy's container log files, read from the start of each
// file, so the first poll of a new pod counts
loki.source.file "alert_feed" {
  targets = [{__path__ = ${toAlloyString(logPath)}}]
  file_match {
    enabled     = true
    sync_period = ${toAlloyString(syncPeriod)}
  }
  forward_to = [loki.process.alert_feed.receiver]
}

// counters only: loki.source.file "pods" ships the same lines to Loki
loki.process "alert_feed" {
  forward_to = []

  stage.cri {}

  // a poll older than the time Alloy takes to find a new file is one that a start without saved
  // positions reads again, and counting it would hide a feed that has stopped
  stage.drop {
    older_than          = "2m"
    drop_counter_reason = "alert feed poll before the cutoff"
  }

  stage.match {
    selector      = ${toAlloyString(`{stream="stderr"} |= ${JSON.stringify(message)}`)}
    pipeline_name = "alert_feed_poll"

    // the series lives as long as the counter is read, so a feed that stops leaves it in place
    // for the rule to see its count stand still
    stage.metrics {
      metric.counter {
        name              = ${toAlloyString(alertFeedPolls.counter)}
        description       = "the hq alert feed's reads of Grafana that succeeded, one per poll line"
        match_all         = true
        action            = "inc"
        max_idle_duration = "720h"
      }
    }
  }
}
`;
}

function toAlloyString(value: string): string {
  // Alloy's escapes are a superset of JSON's.
  return JSON.stringify(value);
}
