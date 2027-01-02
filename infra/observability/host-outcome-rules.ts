import { alertHost } from './alert-host.ts';
import { defineRule } from './define-rule.ts';
import { toAgeSeconds } from './to-age-seconds.ts';
import type { WatchedRule } from './types.ts';

// a daily run, and half a day of room, so one missed run fires
const daySeconds = 24 * 60 * 60;
const dailyStaleSeconds = 1.5 * daySeconds;
const driftLogQuery = `{job="journal", host="${alertHost}", unit="drift-check.service"}`;
const driftRunbook = 'docs/runbooks/prod-apply.md';
const prodLagLogQuery = `{job="journal", host="${alertHost}", unit="prod-behind-main.service"}`;

// Only a verdict written after the unit was last seen outside the failed state can
// explain its failure. A previous run's verdict survives a broken outcome recorder.
const driftUnit =
  'node_systemd_unit_state{job="node-exporter", name="drift-check.service", state="failed"}';

// Take the scrape timestamp before filtering. Otherwise timestamp returns the subquery step.
const lastNotFailed = `max by (instance) (max_over_time((timestamp(${driftUnit}) and ${driftUnit} == 0)[36h:1m]))`;

// The outcomes the host writes to node-exporter's textfile folder in place of Discord posts: the
// drift check, a failed switch, the prod apply's lag behind main, the agent image build and the
// nightly state backup, plus every failed systemd unit.
export const hostOutcomeRules: readonly WatchedRule[] = [
  defineRule({
    name: 'HostDriftCheckStale',
    folder: 'host',
    query: toAgeSeconds('drift_check_last_run_timestamp_seconds'),
    threshold: { op: '>', value: dailyStaleSeconds },
    for: '10m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'the drift check runs daily, so 36 hours is one missed run',
    summary: 'the scheduled drift check last ended {{ humanizeDuration $value }} ago',
    impact: 'A change made to prod by hand goes unseen until the next apply reverts it.',
    firstStep:
      "Read the drift-check timer's last runs on geoffcloud-ovh, and check that its credentials file exists.",
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: driftLogQuery,
    clears: 'A run of the drift check ends.',
    runbook: driftRunbook,
  }),
  defineRule({
    name: 'HostDriftFound',
    folder: 'host',
    query: 'drift_check_drift_found',
    threshold: { op: '>', value: 0 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'prod matches its Pulumi state at each daily drift check',
    summary: 'the last scheduled drift check found prod differs from its Pulumi state',
    impact:
      'A resource in prod differs from the code, and the next apply reverts the change or fails on it.',
    firstStep:
      "Read the drift check's journal for the resources that drifted, and put each change in code or revert it.",
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: driftLogQuery,
    clears: 'A later drift check finds no drift.',
    ownerIf: 'The drift is a change the owner made by hand and wants to keep.',
    runbook: driftRunbook,
  }),
  defineRule({
    name: 'HostDriftCheckFailed',
    folder: 'host',
    query: 'drift_check_failed',
    threshold: { op: '>', value: 0 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each daily drift check reaches its verdict',
    summary: 'the last scheduled drift check failed before it could compare prod with its state',
    impact: 'Nothing tells whether prod has drifted from its code.',
    firstStep: "Read the drift check's journal on geoffcloud-ovh, and fix what failed the run.",
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: driftLogQuery,
    clears: 'A later drift check reaches its verdict.',
    runbook: driftRunbook,
  }),

  // the failure unit writes the failed time, and the activation the passed one
  defineRule({
    name: 'HostSwitchFailed',
    folder: 'host',
    query: [
      'max by (host) (host_switch_last_failure_timestamp_seconds)',
      'unless max by (host) (host_switch_last_success_timestamp_seconds) >= max by (host) (host_switch_last_failure_timestamp_seconds)',
    ].join(' '),
    threshold: { op: '>', value: 0 },
    for: '1m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each activation of a host switch passes, or the next one does',
    summary: `${alertHost}'s last host switch activation failed, and none has passed since`,
    impact: 'The host may run a half-activated system, and merged host changes stay off it.',
    firstStep: `Read journalctl -u switch-geoffcloud -b on ${alertHost} and follow the recovery steps for that server.`,
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: `{job="journal", host="${alertHost}", unit="switch-geoffcloud.service"}`,
    clears: 'An activation passes.',
    ownerIf: 'Recovering the switch needs the host rolled back, which waits on the owner.',
    runbook:
      '{{ if $labels.host }}docs/runbooks/home-server.md{{ else }}docs/runbooks/host-switches.md{{ end }}',
  }),

  // the series exists only while a commit waits
  defineRule({
    name: 'ProdBehindMain',
    folder: 'host',
    query: 'time() - min(prod_unapplied_commit_timestamp_seconds)',
    threshold: { op: '>', value: 7200 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each commit on main that changes a Pulumi input is applied to prod within 2 hours',
    summary:
      'a commit on main that changes a Pulumi input has waited {{ humanizeDuration $value }} for an apply',
    impact: 'Merged changes to prod have not reached it, whatever stopped the release job.',
    firstStep:
      'Read the release job of the Main runs since deployed/prod: when a run held, ask the owner through the item; when one failed or was cancelled, fix it and run it again.',
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: prodLagLogQuery,
    clears: 'deployed/prod reaches the commit.',
    runbook: 'docs/runbooks/prod-apply.md',
  }),
  defineRule({
    name: 'ProdBehindMainStale',
    folder: 'host',
    query: toAgeSeconds('prod_behind_main_last_check_timestamp_seconds'),
    threshold: { op: '>', value: 10_800 },
    for: '5m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'the prod lag check runs every 15 minutes, so 3 hours is twelve missed checks',
    summary:
      'the check of the prod apply against main last reported {{ humanizeDuration $value }} ago',
    impact: 'Nothing tells whether a merged change to prod waits for its apply.',
    firstStep: "Read the prod-behind-main unit's journal on geoffcloud-ovh and fix why it fails.",
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: prodLagLogQuery,
    clears: 'The check writes its metric again.',
  }),

  // A commit's time is its committer time, which a squash merge sets to the merge. A host that
  // builds no agent image writes neither metric and stays quiet; a build unit that fails before its
  // first record fires NodeSystemdServiceFailed.
  defineRule({
    name: 'AgentImageStale',
    folder: 'host',
    query: [
      'time() - max by (host) (agent_image_newest_commit_timestamp_seconds)',
      'unless max by (host) (agent_image_good_commit_timestamp_seconds)',
      '>= max by (host) (agent_image_newest_commit_timestamp_seconds)',
    ].join(' '),
    threshold: { op: '>', value: 7200 },
    for: '5m',

    // an empty result is a good build, or a host that builds no agent image
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'the newest commit on main that changes images/agent has a good build within 2 hours',
    summary:
      'the newest commit that changes images/agent{{ with $labels.host }} on {{ . }}{{ end }} has had no good agent image build for {{ humanizeDuration $value }}',
    impact: 'New agent sessions start on an older agent image than main describes.',
    firstStep: `Read journalctl -u agent-image-build on ${alertHost}, fix the cause, then remove the failed record the journal names so the next run builds again.`,
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: `{job="journal", host="${alertHost}", unit="agent-image-build.service"}`,
    clears: 'A build of the newest commit passes.',
    runbook: 'docs/runbooks/agent-image.md',
  }),

  defineRule({
    name: 'HostStateBackupStale',
    folder: 'host',
    query: toAgeSeconds('host_state_backup_last_success_timestamp_seconds'),
    threshold: { op: '>', value: dailyStaleSeconds },
    for: '10m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'the host state backup succeeds nightly, so 36 hours is one missed night',
    summary: "geoffcloud-ovh's host state backup last succeeded {{ humanizeDuration $value }} ago",
    impact: 'The host state that no other backup covers has no fresh copy.',
    firstStep: "Follow 'Find why a backup is missing' in the host state backup runbook.",
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: `{job="journal", host="${alertHost}", unit="host-state-backup.service"}`,
    clears: 'A backup succeeds.',
    runbook: 'docs/runbooks/host-state-backup.md',
  }),

  // node-exporter's systemd collector, so a host timer that fails before it writes its metric still
  // raises an alert
  defineRule({
    name: 'NodeSystemdServiceFailed',
    folder: 'host',
    query: [
      'node_systemd_unit_state{job="node-exporter", state="failed", name!="home-copy-sender.service"}',

      // The drift check exits nonzero on drift too. Keep the unit alert if it died before
      // recording either outcome.
      'unless on (instance, name) label_replace(',
      '(drift_check_drift_found == 1 or drift_check_failed == 1)',

      // A new run can start and fail between scrapes. Yesterday's verdict cannot cover it.
      `and on (instance) (drift_check_last_run_timestamp_seconds > time() - ${daySeconds})`,
      `and on (instance) (drift_check_last_run_timestamp_seconds >= on (instance) ${lastNotFailed}),`,
      '"name", "drift-check.service", "", "")',
    ].join(' '),
    threshold: { op: '>', value: 0 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'no systemd unit on the host stays failed',
    summary: `the unit {{ $labels.name }} on ${alertHost} has failed`,
    impact: 'The work the unit does, such as a timer that writes a metric, has stopped.',
    firstStep: `Read the unit's journal on ${alertHost} and fix why it fails.`,
    dashboard: 'General / Node Exporter / Nodes / CPU',
    logQuery: `{job="journal", host="${alertHost}", unit="{{ $labels.name }}"}`,
    clears: 'The unit leaves the failed state.',
  }),
];
