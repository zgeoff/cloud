import type { GrafanaRuleCase } from './types.ts';

const cloud = { acts: 'agent', repo: 'zgeoff/cloud' };

// The promtool cases of the rules on the copy to the home server. A negative timestamp puts the last
// record far enough back without a day of samples.
export const homeCopyRuleCases: readonly GrafanaRuleCase[] = [
  {
    rule: 'HomeCopyStale',
    outcome: 'fires',
    behaviour: 'fires for the one dataset whose last copy is over 36 hours old',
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
        labels: { dataset: 'host-secrets', ...cloud },
        annotations: {
          summary: 'the home server last got a new copy of host-secrets 1d 12h 16m 40s ago',
        },
      },
    ],
  },
  {
    rule: 'HomeCopyStale',
    outcome: 'clears',
    behaviour: 'stays quiet while every dataset is copied on time',
    series: [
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
        labels: { dataset: 'imp-db-backups', ...cloud },
        annotations: {
          summary: 'the home server last got a new copy of imp-db-backups 1d 14h 0m 0s ago',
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
          summary: "the home server's pool rpool is unhealthy, missing or not reported",
        },
      },
    ],
  },
  {
    rule: 'HomePoolUnhealthy',
    outcome: 'fires',
    behaviour: 'fires for the one pool the home server stops reporting',
    series: [
      { series: 'home_pool_healthy{pool="rpool"}', values: '1x10' },
      { series: 'home_pool_healthy{pool="fast"}', values: '1x10' },
    ],
    evalTime: '7m',
    alerts: [
      {
        labels: { pool: 'bulk', ...cloud },
        annotations: {
          summary: "the home server's pool bulk is unhealthy, missing or not reported",
        },
      },
    ],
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
