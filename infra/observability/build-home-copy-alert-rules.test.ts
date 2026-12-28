import { expect, test } from 'bun:test';
import { buildHomeCopyAlertRules } from './build-home-copy-alert-rules.ts';

test('it builds a rule for each dataset and pool, the run and the database copy', () => {
  expect(buildHomeCopyAlertRules()).toStrictEqual([
    {
      alert: 'HomeCopyStale',
      expr: 'time() - home_copy_last_success_timestamp_seconds{dataset="host-secrets"} > 129600 or absent(home_copy_last_success_timestamp_seconds{dataset="host-secrets"})',
      for: '5m',
      labels: { severity: 'warning', dataset: 'host-secrets' },
      annotations: {
        summary: 'The home server has had no new copy of host-secrets for over 36 hours.',
        description:
          'Read journalctl -u home-copy-sender on geoffcloud-ovh and docs/runbooks/home-copy.md.',
      },
    },
    {
      alert: 'HomeCopyStale',
      expr: 'time() - home_copy_last_success_timestamp_seconds{dataset="imp-db-backups"} > 129600 or absent(home_copy_last_success_timestamp_seconds{dataset="imp-db-backups"})',
      for: '5m',
      labels: { severity: 'warning', dataset: 'imp-db-backups' },
      annotations: {
        summary: 'The home server has had no new copy of imp-db-backups for over 36 hours.',
        description:
          'Read journalctl -u home-copy-sender on geoffcloud-ovh and docs/runbooks/home-copy.md.',
      },
    },
    {
      alert: 'HomeCopyStale',
      expr: 'time() - home_copy_last_success_timestamp_seconds{dataset="cluster-volumes"} > 129600 or absent(home_copy_last_success_timestamp_seconds{dataset="cluster-volumes"})',
      for: '5m',
      labels: { severity: 'warning', dataset: 'cluster-volumes' },
      annotations: {
        summary: 'The home server has had no new copy of cluster-volumes for over 36 hours.',
        description:
          'Read journalctl -u home-copy-sender on geoffcloud-ovh and docs/runbooks/home-copy.md.',
      },
    },
    {
      alert: 'HomePoolUnhealthy',
      expr: 'home_pool_healthy{pool="rpool"} == 0 or absent(home_pool_healthy{pool="rpool"})',
      for: '5m',
      labels: { severity: 'warning', pool: 'rpool' },
      annotations: {
        summary: "The home server's pool rpool is unhealthy, missing or not reported.",
        description: 'Read zpool status rpool on the home server and docs/runbooks/home-copy.md.',
      },
    },
    {
      alert: 'HomePoolUnhealthy',
      expr: 'home_pool_healthy{pool="fast"} == 0 or absent(home_pool_healthy{pool="fast"})',
      for: '5m',
      labels: { severity: 'warning', pool: 'fast' },
      annotations: {
        summary: "The home server's pool fast is unhealthy, missing or not reported.",
        description: 'Read zpool status fast on the home server and docs/runbooks/home-copy.md.',
      },
    },
    {
      alert: 'HomePoolUnhealthy',
      expr: 'home_pool_healthy{pool="bulk"} == 0 or absent(home_pool_healthy{pool="bulk"})',
      for: '5m',
      labels: { severity: 'warning', pool: 'bulk' },
      annotations: {
        summary: "The home server's pool bulk is unhealthy, missing or not reported.",
        description: 'Read zpool status bulk on the home server and docs/runbooks/home-copy.md.',
      },
    },
    {
      alert: 'HomeCopyNotRunning',
      expr: 'time() - home_copy_last_run_timestamp_seconds > 129600 or absent(home_copy_last_run_timestamp_seconds)',
      for: '5m',
      labels: { severity: 'warning' },
      annotations: {
        summary:
          'The copy to the home server has not run for over 36 hours, so the pool health it reported is old too.',
        description:
          'Read journalctl -u home-copy-sender on geoffcloud-ovh and docs/runbooks/home-copy.md.',
      },
    },
    {
      alert: 'HomeCopyDatabaseStale',
      expr: 'time() - home_copy_database_last_success_timestamp_seconds > 129600 or absent(home_copy_database_last_success_timestamp_seconds)',
      for: '5m',
      labels: { severity: 'warning' },
      annotations: {
        summary:
          'The copy to the home server has had no fresh impd database copy for over 36 hours.',
        description:
          'Read journalctl -u home-copy-sender on geoffcloud-ovh and docs/runbooks/home-copy.md.',
      },
    },
  ]);
});
