import type { GrafanaRuleCase } from './types.ts';

const cloud = { acts: 'agent', repo: 'zgeoff/cloud' };

// The promtool cases of the rules on the host's textfile outcomes and its systemd units. A negative
// timestamp puts the last record far enough back without a day of samples.
export const hostOutcomeRuleCases: readonly GrafanaRuleCase[] = [
  {
    rule: 'HostDriftCheckStale',
    outcome: 'fires',
    behaviour: 'fires when the drift check last ended over 36 hours ago',
    series: [{ series: 'drift_check_last_run_timestamp_seconds', values: '-130000x20' }],
    evalTime: '15m',
    alerts: [
      {
        labels: cloud,
        annotations: { summary: 'the scheduled drift check last ended 1d 12h 21m 40s ago' },
      },
    ],
  },
  {
    rule: 'HostDriftCheckStale',
    outcome: 'clears',
    behaviour: 'stays quiet while the drift check ends on time',
    series: [{ series: 'drift_check_last_run_timestamp_seconds', values: '0+60x20' }],
    evalTime: '15m',
    alerts: [],
  },

  {
    rule: 'HostDriftFound',
    outcome: 'fires',
    behaviour: 'fires when the last drift check found drift',
    series: [{ series: 'drift_check_drift_found', values: '1x10' }],
    evalTime: '6m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: 'the last scheduled drift check found prod differs from its Pulumi state',
        },
      },
    ],
  },
  {
    rule: 'HostDriftFound',
    outcome: 'clears',
    behaviour: 'stays quiet when the last drift check found none',
    series: [{ series: 'drift_check_drift_found', values: '0x10' }],
    evalTime: '6m',
    alerts: [],
  },

  {
    rule: 'HostDriftCheckFailed',
    outcome: 'fires',
    behaviour: 'fires when the last drift check failed',
    series: [{ series: 'drift_check_failed', values: '1x10' }],
    evalTime: '6m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary:
            'the last scheduled drift check failed before it could compare prod with its state',
        },
      },
    ],
  },
  {
    rule: 'HostDriftCheckFailed',
    outcome: 'clears',
    behaviour: 'stays quiet when the last drift check ran to its end',
    series: [{ series: 'drift_check_failed', values: '0x10' }],
    evalTime: '6m',
    alerts: [],
  },

  {
    rule: 'HostSwitchFailed',
    outcome: 'fires',
    behaviour: 'fires when a switch failed after the last one that passed',
    series: [
      { series: 'host_switch_last_failure_timestamp_seconds{commit="bbbb"}', values: '200x10' },
      { series: 'host_switch_last_success_timestamp_seconds{commit="aaaa"}', values: '100x10' },
      {
        series: 'host_switch_last_success_timestamp_seconds{commit="cccc",host="geoffcloud-home"}',
        values: '300x10',
      },
    ],
    evalTime: '3m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: "geoffcloud-ovh's last host switch activation failed, and none has passed since",
        },
      },
    ],
  },
  {
    rule: 'HostSwitchFailed',
    outcome: 'clears',
    behaviour: 'stays quiet once a switch passed after the failed one',
    series: [
      { series: 'host_switch_last_failure_timestamp_seconds{commit="bbbb"}', values: '200x10' },
      { series: 'host_switch_last_success_timestamp_seconds{commit="cccc"}', values: '300x10' },
    ],
    evalTime: '3m',
    alerts: [],
  },

  {
    rule: 'ProdBehindMain',
    outcome: 'fires',
    behaviour: 'fires when a commit that changes a Pulumi input has waited over 2 hours',
    series: [{ series: 'prod_unapplied_commit_timestamp_seconds', values: '-8000x20' }],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary:
            'a commit on main that changes a Pulumi input has waited 2h 23m 20s for an apply',
        },
      },
    ],
  },
  {
    rule: 'ProdBehindMain',
    outcome: 'clears',
    behaviour: 'stays quiet while no commit waits for an apply',
    series: [{ series: 'prod_behind_main_last_check_timestamp_seconds', values: '0+60x20' }],
    evalTime: '10m',
    alerts: [],
  },

  {
    rule: 'ProdBehindMainStale',
    outcome: 'fires',
    behaviour: 'fires when the prod lag check last reported over 3 hours ago',
    series: [{ series: 'prod_behind_main_last_check_timestamp_seconds', values: '-11000x20' }],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: 'the check of the prod apply against main last reported 3h 13m 20s ago',
        },
      },
    ],
  },
  {
    rule: 'ProdBehindMainStale',
    outcome: 'clears',
    behaviour: 'stays quiet while the prod lag check reports',
    series: [{ series: 'prod_behind_main_last_check_timestamp_seconds', values: '0+60x20' }],
    evalTime: '10m',
    alerts: [],
  },

  {
    rule: 'AgentImageStale',
    outcome: 'fires',
    behaviour: 'reports a missing home build when the other server built the same commit',
    series: [
      {
        series: 'agent_image_newest_commit_timestamp_seconds{commit="bbbb",host="geoffcloud-home"}',
        values: '-8000x20',
      },
      { series: 'agent_image_newest_commit_timestamp_seconds{commit="bbbb"}', values: '-8000x20' },
      { series: 'agent_image_good_commit_timestamp_seconds', values: '-8000x20' },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: { host: 'geoffcloud-home', ...cloud },
        annotations: {
          summary:
            'the newest commit that changes images/agent on geoffcloud-home has had no good agent image build for 2h 23m 20s',
        },
      },
    ],
  },
  {
    rule: 'AgentImageStale',
    outcome: 'fires',
    behaviour: 'fires when the newest commit has had no good build for over 2 hours',
    series: [
      {
        series: 'agent_image_newest_commit_timestamp_seconds{commit="bbbb"}',
        values: '-8000x20',
      },
      { series: 'agent_image_good_commit_timestamp_seconds', values: '-9000x20' },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary:
            'the newest commit that changes images/agent has had no good agent image build for 2h 23m 20s',
        },
      },
    ],
  },
  {
    rule: 'AgentImageStale',
    outcome: 'clears',
    behaviour: "stays quiet once the newest commit's image holds the agent alias",
    series: [
      {
        series: 'agent_image_newest_commit_timestamp_seconds{commit="bbbb"}',
        values: '-8000x20',
      },
      { series: 'agent_image_good_commit_timestamp_seconds', values: '-8000x20' },
    ],
    evalTime: '10m',
    alerts: [],
  },
  {
    rule: 'AgentImageStale',
    outcome: 'clears',
    behaviour: 'stays quiet on a host that writes neither build metric',
    series: [{ series: 'agent_image_build_failed', values: '0x150' }],
    evalTime: '2h10m',
    alerts: [],
  },

  {
    rule: 'HostStateBackupStale',
    outcome: 'fires',
    behaviour: 'fires when the host state backup last succeeded over 36 hours ago',
    series: [{ series: 'host_state_backup_last_success_timestamp_seconds', values: '-130000x20' }],
    evalTime: '15m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: "geoffcloud-ovh's host state backup last succeeded 1d 12h 21m 40s ago",
        },
      },
    ],
  },
  {
    rule: 'HostStateBackupStale',
    outcome: 'clears',
    behaviour: 'stays quiet while the backup succeeds on time',
    series: [{ series: 'host_state_backup_last_success_timestamp_seconds', values: '0+60x20' }],
    evalTime: '15m',
    alerts: [],
  },

  {
    rule: 'NodeSystemdServiceFailed',
    outcome: 'fires',
    behaviour:
      'reports a unit still failed a day after the last verdict even without a visible retry',
    series: [
      {
        series:
          'node_systemd_unit_state{job="node-exporter", name="drift-check.service", state="failed"}',
        values: '0 1x29',
      },
      { series: 'drift_check_drift_found', values: '1x30' },
      { series: 'drift_check_last_run_timestamp_seconds', values: '60x30' },
    ],
    interval: '1h',
    evaluationInterval: '1h',
    evalTime: '26h',
    alerts: [
      {
        labels: { job: 'node-exporter', name: 'drift-check.service', state: 'failed', ...cloud },
        annotations: { summary: 'the unit drift-check.service on geoffcloud-ovh has failed' },
      },
    ],
  },
  {
    rule: 'NodeSystemdServiceFailed',
    outcome: 'clears',
    behaviour: 'leaves a recorded drift verdict to HostDriftFound',
    series: [
      {
        series:
          'node_systemd_unit_state{job="node-exporter", name="drift-check.service", state="failed"}',
        values: '0 1x10',
      },
      { series: 'drift_check_drift_found', values: '1x10' },
      { series: 'drift_check_last_run_timestamp_seconds', values: '60x10' },
      {
        series:
          'node_systemd_unit_state{job="node-exporter", name="home-copy-sender.service", state="failed"}',
        values: '1x10',
      },
    ],
    evalTime: '7m',
    alerts: [],
  },
  {
    rule: 'NodeSystemdServiceFailed',
    outcome: 'fires',
    behaviour: 'reports a failed drift unit when a previous verdict predates the retry',
    series: [
      {
        series:
          'node_systemd_unit_state{job="node-exporter", name="drift-check.service", state="failed"}',
        values: '0 1x10',
      },
      { series: 'drift_check_drift_found', values: '1x10' },
      { series: 'drift_check_last_run_timestamp_seconds', values: '-60x10' },
    ],
    evalTime: '7m',
    alerts: [
      {
        labels: { job: 'node-exporter', name: 'drift-check.service', state: 'failed', ...cloud },
        annotations: { summary: 'the unit drift-check.service on geoffcloud-ovh has failed' },
      },
    ],
  },
  {
    rule: 'NodeSystemdServiceFailed',
    outcome: 'fires',
    behaviour: 'fires when a systemd service has failed for 5 minutes',
    series: [
      {
        series:
          'node_systemd_unit_state{job="node-exporter", name="example.service", state="failed"}',
        values: '1x10',
      },
      { series: 'drift_check_failed', values: '1x10' },
    ],
    evalTime: '7m',
    alerts: [
      {
        labels: { job: 'node-exporter', name: 'example.service', state: 'failed', ...cloud },
        annotations: { summary: 'the unit example.service on geoffcloud-ovh has failed' },
      },
    ],
  },
  {
    rule: 'NodeSystemdServiceFailed',
    outcome: 'clears',
    behaviour: 'stays quiet while no systemd service has failed',
    series: [
      {
        series:
          'node_systemd_unit_state{job="node-exporter", name="example.service", state="failed"}',
        values: '0x10',
      },
    ],
    evalTime: '7m',
    alerts: [],
  },
];
