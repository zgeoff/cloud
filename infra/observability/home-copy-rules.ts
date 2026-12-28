import { topology } from '@zgeoff/cloud-topology';
import { defineRule } from './define-rule.ts';
import { toAgeSeconds } from './to-age-seconds.ts';
import { toMissingAsZero } from './to-missing-as-zero.ts';
import type { WatchedRule } from './types.ts';

// a daily run at 03:30, and 12 hours for it to finish
const staleAfterSeconds = 36 * 60 * 60;

const logQuery = '{job="journal", unit="home-copy-sender.service"}';
const runbook = 'docs/runbooks/home-copy.md';

// The copy of geoffcloud-ovh's datasets to the home server (nixos/modules/home-copy-sender.sh),
// which also reports the home server's pools. Each query joins one branch per dataset or pool with
// or, because absent() answers only for the series it names: one that stops reporting would hide
// behind the others.
export const homeCopyRules: readonly WatchedRule[] = [
  defineRule({
    name: 'HomeCopyStale',
    folder: 'host',
    query: topology.homeCopy.datasets
      .map((dataset) =>
        toAgeSeconds(`home_copy_last_success_timestamp_seconds{dataset="${dataset}"}`),
      )
      .join(' or '),
    threshold: { op: '>', value: staleAfterSeconds },
    for: '5m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each dataset is copied to the home server daily, so 36 hours is one missed copy',
    summary:
      'the home server last got a new copy of {{ $labels.dataset }} {{ humanizeDuration $value }} ago',
    impact: "The home server's copy of the dataset, which a restore of the host reads, is old.",
    firstStep: 'Read journalctl -u home-copy-sender on geoffcloud-ovh and fix why the copy fails.',
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery,
    clears: 'A copy of the dataset succeeds.',
    runbook,
  }),
  defineRule({
    name: 'HomePoolUnhealthy',
    folder: 'host',
    query: topology.homeCopy.pools
      .map((pool) => toMissingAsZero(`home_pool_healthy{pool="${pool}"}`))
      .join(' or '),
    threshold: { op: '<', value: 1 },
    for: '5m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: "each of the home server's pools stays online and healthy",
    summary: "the home server's pool {{ $labels.pool }} is unhealthy, missing or not reported",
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
    query: toAgeSeconds('home_copy_database_last_success_timestamp_seconds'),
    threshold: { op: '>', value: staleAfterSeconds },
    for: '5m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'the copy makes a fresh copy of impd's database daily',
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
