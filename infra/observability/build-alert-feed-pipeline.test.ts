import { expect, test } from 'bun:test';
import { buildAlertFeedPipeline } from './build-alert-feed-pipeline.ts';

test("it counts the alert feed's stderr poll lines from the start of boxxy's log files after a cutoff for history, and forwards no line", () => {
  expect(buildAlertFeedPipeline('/var/log/pods/boxxy_boxxy-*/boxxy/*.log')).toStrictEqual(`
// the hq alert feed's poll lines, from boxxy's container log files, read from the start of each
// file, so the first poll of a new pod counts
loki.source.file "alert_feed" {
  targets = [{__path__ = "/var/log/pods/boxxy_boxxy-*/boxxy/*.log"}]
  file_match {
    enabled     = true
    sync_period = "10s"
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
    selector      = "{stream=\\"stderr\\"} |= \\"\\\\\\"message\\\\\\":\\\\\\"alert feed: read Grafana, \\""
    pipeline_name = "alert_feed_poll"

    // the series lives as long as the counter is read, so a feed that stops leaves it in place
    // for the rule to see its count stand still
    stage.metrics {
      metric.counter {
        name              = "boxxy_alert_feed_polls_total"
        description       = "the hq alert feed's reads of Grafana that succeeded, one per poll line"
        match_all         = true
        action            = "inc"
        max_idle_duration = "720h"
      }
    }
  }
}
`);
});

test('it looks for new log files at the given sync period', () => {
  expect(
    buildAlertFeedPipeline('/var/log/pods/boxxy_boxxy-*/boxxy/*.log', { syncPeriod: '1s' }),
  ).toInclude('  file_match {\n    enabled     = true\n    sync_period = "1s"\n  }\n');
});
