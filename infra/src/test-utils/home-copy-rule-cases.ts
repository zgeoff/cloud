import type { GrafanaRuleCase } from './types.ts';

const cloud = { acts: 'agent', repo: 'zgeoff/cloud' };

// The promtool cases of the rules on the copy to the home server. A negative timestamp puts the last
// record far enough back without a day of samples.
export const homeCopyRuleCases: readonly GrafanaRuleCase[] = [
  {
    rule: 'HomeCopyStale',
    outcome: 'fires',
    behaviour: 'fires once when a run misses all three datasets',
    series: [
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="host-secrets"}',
        values: '-130000x20',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="imp-db-backups"}',
        values: '-129900x20',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="cluster-volumes"}',
        values: '-129800x20',
      },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: 'the home copy failed or a dataset has no recorded success in 36 hours',
        },
      },
    ],
  },
  {
    rule: 'HomeCopyStale',
    outcome: 'fires',
    behaviour: 'fires when one dataset is overdue and two are current',
    series: [
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="host-secrets"}',
        values: '-130000x20',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="imp-db-backups"}',
        values: '0+60x20',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="cluster-volumes"}',
        values: '0+60x20',
      },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: 'the home copy failed or a dataset has no recorded success in 36 hours',
        },
      },
    ],
  },
  {
    rule: 'HomeCopyStale',
    outcome: 'fires',
    behaviour: 'keeps one alert after a failed sender resets before the deadline',
    series: [
      {
        series:
          'node_systemd_unit_state{job="node-exporter", name="home-copy-sender.service", state="failed"}',
        values: '0 1x6 0x12',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="host-secrets"}',
        values: '0x20',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="imp-db-backups"}',
        values: '0x20',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="cluster-volumes"}',
        values: '0x20',
      },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: 'the home copy failed or a dataset has no recorded success in 36 hours',
        },
      },
    ],
  },
  {
    rule: 'HomeCopyStale',
    outcome: 'clears',
    behaviour: 'clears after every dataset gets a fresh copy following the failure',
    series: [
      {
        series:
          'node_systemd_unit_state{job="node-exporter", name="home-copy-sender.service", state="failed"}',
        values: '1x6 0x12',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="host-secrets"}',
        values: '0+60x20',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="imp-db-backups"}',
        values: '0+60x20',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="cluster-volumes"}',
        values: '0+60x20',
      },
    ],
    evalTime: '10m',
    alerts: [],
  },

  {
    rule: 'HomeCopyStale',
    outcome: 'fires',
    behaviour: 'fires for the one dataset the home server stops reporting',
    series: [
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="host-secrets"}',
        values: '0+3600x40',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="cluster-volumes"}',
        values: '0+3600x40',
      },
    ],
    interval: '1h',
    evaluationInterval: '1h',
    evalTime: '38h',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: 'the home copy failed or a dataset has no recorded success in 36 hours',
        },
      },
    ],
  },

  {
    rule: 'HomePoolUnhealthy',
    outcome: 'fires',
    behaviour: 'fires for the one pool the home server reports unhealthy',
    series: [
      { series: 'home_pool_healthy{pool="rpool"}', values: '0x10' },
      { series: 'home_pool_healthy{pool="fast"}', values: '1x10' },
      { series: 'home_pool_healthy{pool="bulk"}', values: '1x10' },
    ],
    evalTime: '7m',
    alerts: [
      {
        labels: { pool: 'rpool', ...cloud },
        annotations: {
          summary: "the home server's pool rpool is unhealthy or missing",
        },
      },
    ],
  },
  {
    rule: 'HomePoolUnhealthy',
    outcome: 'clears',
    behaviour: 'stays quiet for a pool that no run has read',
    series: [
      { series: 'home_pool_healthy{pool="rpool"}', values: '1x10' },
      { series: 'home_pool_healthy{pool="fast"}', values: '1x10' },
    ],
    evalTime: '7m',
    alerts: [],
  },
  {
    rule: 'HomePoolUnhealthy',
    outcome: 'clears',
    behaviour: 'stays quiet while every pool is healthy',
    series: [
      { series: 'home_pool_healthy{pool="rpool"}', values: '1x10' },
      { series: 'home_pool_healthy{pool="fast"}', values: '1x10' },
      { series: 'home_pool_healthy{pool="bulk"}', values: '1x10' },
    ],
    evalTime: '7m',
    alerts: [],
  },

  {
    rule: 'HomeCopyNotRunning',
    outcome: 'fires',
    behaviour: 'fires when the copy last ran over 36 hours ago',
    series: [{ series: 'home_copy_last_run_timestamp_seconds', values: '-130000x20' }],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: 'the copy to the home server last ran 1d 12h 16m 40s ago',
        },
      },
    ],
  },
  {
    rule: 'HomeCopyNotRunning',
    outcome: 'clears',
    behaviour: 'stays quiet while the copy runs on time',
    series: [{ series: 'home_copy_last_run_timestamp_seconds', values: '0+60x20' }],
    evalTime: '10m',
    alerts: [],
  },

  {
    rule: 'HomeCopyDatabaseStale',
    outcome: 'clears',
    behaviour: 'leaves a failed database step to the same sender alert as the datasets',
    series: [
      { series: 'home_copy_database_last_success_timestamp_seconds', values: '-130000x20' },
      {
        series:
          'node_systemd_unit_state{job="node-exporter", name="home-copy-sender.service", state="failed"}',
        values: '1x20',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="host-secrets"}',
        values: '-30x20',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="cluster-volumes"}',
        values: '-10x20',
      },
      {
        series: 'home_copy_last_success_timestamp_seconds{dataset="imp-db-backups"}',
        values: '-20x20',
      },
    ],
    evalTime: '10m',
    alerts: [],
  },
  {
    rule: 'HomeCopyDatabaseStale',
    outcome: 'fires',
    behaviour: "fires when the newest copy of impd's database is over 36 hours old",
    series: [{ series: 'home_copy_database_last_success_timestamp_seconds', values: '-130000x20' }],
    evalTime: '10m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: "the home server's newest copy of impd's database is 1d 12h 16m 40s old",
        },
      },
    ],
  },
  {
    rule: 'HomeCopyDatabaseStale',
    outcome: 'clears',
    behaviour: "stays quiet while impd's database is copied on time",
    series: [{ series: 'home_copy_database_last_success_timestamp_seconds', values: '0+60x20' }],
    evalTime: '10m',
    alerts: [],
  },
];
