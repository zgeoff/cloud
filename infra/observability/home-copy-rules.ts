import { topology } from '@zgeoff/cloud-topology';
import { defineRule } from './define-rule.ts';
import { toAgeSeconds } from './to-age-seconds.ts';
import { toMissingAsZero } from './to-missing-as-zero.ts';
import type { WatchedRule } from './types.ts';

// a daily run at 03:30, and 12 hours for it to finish
const staleHours = 36;
const staleAfterSeconds = staleHours * 60 * 60;
const logQuery = '{job="journal", unit="home-copy-sender.service"}';
const runbook = 'docs/runbooks/home-copy.md';

// Check for each missing dataset before taking the oldest age. One sender copies all three.
const copyTimes = topology.homeCopy.datasets
  .map((dataset) =>
    toMissingAsZero(`home_copy_last_success_timestamp_seconds{dataset="${dataset}"}`),
  )
  .join(' or ');

// A host switch can clear the failed unit before the missed copy ages past its deadline.
// Require a fresh copy after the failure, even if systemd has since forgotten it.
const sender =
  'node_systemd_unit_state{job="node-exporter", name="home-copy-sender.service", state="failed"}';

const lastFailure = `max(max_over_time((timestamp(${sender}) and ${sender} == 1)[${staleHours}h:1m]))`;

export const homeCopyRules: readonly WatchedRule[] = [
  defineRule({
    name: 'HomeCopyStale',
    folder: 'host',
    query: `min(${copyTimes}) - (${lastFailure} or vector(time() - ${staleAfterSeconds}))`,
    threshold: { op: '<', value: 0 },
    for: '5m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each dataset reaches home within 36 hours and after any sender failure',
    summary: 'the home copy failed or a dataset has no recorded success in 36 hours',
    impact: 'A restore from the home server can lose recent changes.',
    firstStep:
      'Check the database and dataset steps in journalctl -u home-copy-sender on geoffcloud-ovh.',
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery,
    clears: 'Every dataset has a recent copy after the last failure.',
    runbook,
  }),
  defineRule({
    name: 'HomePoolUnhealthy',
    folder: 'host',
    query: topology.homeCopy.pools.map((pool) => `home_pool_healthy{pool="${pool}"}`).join(' or '),
    threshold: { op: '<', value: 1 },
    for: '5m',

    // no run has read the pool: a run that can't ask fails its unit, and a dead exporter raises the
    // rule on the last run
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: "each of the home server's pools stays online and healthy",
    summary: "the home server's pool {{ $labels.pool }} is unhealthy or missing",
    impact: 'The copies on the home server may be lost or unreadable.',
    firstStep: 'Read zpool status for the pool on the home server.',
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery,
    clears: 'The pool reports healthy.',
    ownerIf: 'A drive of the home server needs replacing.',
    runbook,
  }),
  defineRule({
    name: 'HomeCopyNotRunning',
    folder: 'host',
    query: toAgeSeconds('home_copy_last_run_timestamp_seconds'),
    threshold: { op: '>', value: staleAfterSeconds },
    for: '5m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'the copy to the home server runs daily, so 36 hours is one missed run',
    summary: 'the copy to the home server last ran {{ humanizeDuration $value }} ago',
    impact: 'The pool health it reports is old too.',
    firstStep: "Read the home-copy-sender timer's last runs on geoffcloud-ovh.",
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery,
    clears: 'The copy runs.',
    runbook,
  }),
  defineRule({
    name: 'HomeCopyDatabaseStale',
    folder: 'host',

    // A failed sender already covers its database step until the next successful copy.
    query: [
      `0 * (min(${copyTimes}) < ${lastFailure})`,
      `or max(${toAgeSeconds('home_copy_database_last_success_timestamp_seconds')})`,
    ].join(' '),
    threshold: { op: '>', value: staleAfterSeconds },
    for: '5m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: "the copy makes a fresh copy of impd's database daily",
    summary:
      "the home server's newest copy of impd's database is {{ humanizeDuration $value }} old",
    impact: 'A restore of impd from the home server loses the changes since that copy.',
    firstStep: 'Read journalctl -u home-copy-sender on geoffcloud-ovh for the database copy step.',
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery,
    clears: 'A fresh database copy lands before a snapshot.',
    runbook,
  }),
];
