import { alertFeedPolls } from './alert-feed-polls.ts';

// Counts the hq alert feed's poll lines from boxxy's container log files. The server writes each
// log entry to stderr as one JSON object, so the line filter matches the message's start inside it.
export function buildAlertFeedPipeline(logPath: string): string {
  const message = `"message":"${alertFeedPolls.linePrefix}`;

  return `
// the hq alert feed's poll lines, from boxxy's container log files, read from the start of each
// file, so the first poll of a new pod counts
loki.source.file "alert_feed" {
  targets = [{__path__ = ${toAlloyString(logPath)}}]
  file_match {
    enabled     = true
    sync_period = "10s"
  }
  forward_to = [loki.process.alert_feed.receiver]
}

// counters only: the pod log pipeline already sends these lines to Loki
loki.process "alert_feed" {
  forward_to = []

  stage.cri {}

  stage.match {
    selector      = ${toAlloyString(`{stream="stderr"} |= ${JSON.stringify(message)}`)}
    pipeline_name = "alert_feed_poll"

    // a poll older than the time Alloy takes to find a new file is one that a start without saved
    // positions reads again, and counting it would hide a feed that has stopped
    stage.drop {
      older_than          = "2m"
      drop_counter_reason = "alert feed poll before the cutoff"
    }

    // one series for every log file, so a new pod or a rotated file adds to the same count
    stage.label_drop {
      values = ["filename"]
    }

    // Alloy drops the series after 720h with no poll, and on a reload of its config, so a rule
    // over the count reads a missing series as no poll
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
