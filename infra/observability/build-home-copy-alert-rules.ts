import type { AlertRule } from './build-alert-rules.ts';

// the datasets and pools that the sender on geoffcloud reports, the defaults of
// nixos/modules/home-copy-sender.nix
const datasets = ['host-secrets', 'imp-db-backups', 'rancher'];
const pools = ['rpool', 'fast', 'bulk'];

// one rule per dataset and per pool, because absent() answers only for the series it names: one
// that stops reporting would hide behind the others
export function buildHomeCopyAlertRules(): readonly AlertRule[] {
  return [
    ...datasets.map((dataset) => buildStaleDatasetRule(dataset)),
    ...pools.map((pool) => buildUnhealthyPoolRule(pool)),
    buildStaleRunRule(
      'HomeCopyNotRunning',
      'home_copy_last_run_timestamp_seconds',
      'The copy to the home server has not run for over 36 hours, so the pool health it reported is old too.',
    ),
    buildStaleRunRule(
      'HomeCopyDatabaseStale',
      'home_copy_database_last_success_timestamp_seconds',
      'The copy to the home server has had no fresh impd database copy for over 36 hours.',
    ),
  ];
}

const description =
  'Read journalctl -u home-copy-sender on geoffcloud and docs/runbooks/home-copy.md.';

function buildStaleDatasetRule(dataset: string): AlertRule {
  const series = `home_copy_last_success_timestamp_seconds{dataset="${dataset}"}`;

  return {
    alert: 'HomeCopyStale',
    expr: buildStaleExpression(series),
    for: '5m',
    labels: { severity: 'warning' },
    annotations: {
      summary: `The home server has had no new copy of ${dataset} for over 36 hours.`,
      description,
    },
  };
}

// a daily run at 03:30, and 12 hours for it to finish
const staleAfterSeconds = 36 * 60 * 60;

function buildStaleExpression(series: string): string {
  return `time() - ${series} > ${staleAfterSeconds} or absent(${series})`;
}

function buildUnhealthyPoolRule(pool: string): AlertRule {
  const series = `home_pool_healthy{pool="${pool}"}`;

  return {
    alert: 'HomePoolUnhealthy',
    expr: `${series} == 0 or absent(${series})`,
    for: '5m',
    labels: { severity: 'warning' },
    annotations: {
      summary: `The home server's pool ${pool} is unhealthy, missing or not reported.`,
      description: `Read zpool status ${pool} on the home server and docs/runbooks/home-copy.md.`,
    },
  };
}

function buildStaleRunRule(alert: string, series: string, summary: string): AlertRule {
  return {
    alert,
    expr: buildStaleExpression(series),
    for: '5m',
    labels: { severity: 'warning' },
    annotations: { summary, description },
  };
}
