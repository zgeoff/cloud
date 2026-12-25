import { defineRule } from './define-rule.ts';
import { toAgeSeconds } from './to-age-seconds.ts';
import type { WatchedRule } from './types.ts';

const swapNeedsOwner =
  "Swapping a drive needs the owner's approval: ask for it through the item, with the drive's serial and the step of docs/runbooks/replace-a-drive.md you have reached.";

const driveLogQuery = '{job="journal", unit=~"nvme-health.service|smartd.service"}';

// The host's two NVMe drives mirror each other, so one can fail with no data lost. An hourly host
// timer (nixos/modules/nvme-health.nix) writes the drives' health, and node-exporter reads the
// pools' state. The PrometheusRule copies in build-drive-rules.ts post to Discord until step 4.
export const driveRules: readonly WatchedRule[] = [
  // replace a drive by 80% of the writes its maker rates it for, which leaves time to plan it
  defineRule({
    name: 'NVMeDriveWorn',
    folder: 'host',
    query: 'nvme_health_life_used_ratio',
    threshold: { op: '>', value: 0.8 },
    for: '15m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each drive is replaced before it has used 80% of the writes its maker rates it for',
    summary:
      'NVMe drive {{ $labels.serial }} on geoffcloud-ovh has used {{ $value | humanizePercentage }} of its rated life',
    impact:
      'The drive nears the end of its rated life; when it fails, tank and rpool lose their mirror.',
    firstStep: "Plan the swap as 'Swap the drive' in docs/runbooks/replace-a-drive.md says.",
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery: driveLogQuery,
    clears: 'A new drive replaces it.',
    ownerIf: swapNeedsOwner,
    runbook: 'docs/runbooks/replace-a-drive.md',
  }),

  // A healthy drive has all its spare blocks, and raises its own warning at 10% left, so half gives
  // notice before that. Each branch counts once per drive.
  defineRule({
    name: 'NVMeDriveFailing',
    folder: 'host',
    query:
      'count by (serial) ((nvme_health_critical_warning > 0) or (nvme_health_available_spare_ratio < 0.5))',
    threshold: { op: '>', value: 0 },
    for: '15m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each drive raises no critical warning and keeps over half of its spare blocks',
    summary:
      'NVMe drive {{ $labels.serial }} on geoffcloud-ovh reports a critical warning or has lost over half of its spare blocks',
    impact: 'The drive may fail soon; when it does, tank and rpool lose their mirror.',
    firstStep:
      "Read smartd's journal on geoffcloud-ovh for the warning's kind. A temperature warning needs no new drive. For any other, follow 'Swap the drive' in docs/runbooks/replace-a-drive.md.",
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery: driveLogQuery,
    clears:
      'The drive takes the warning back and keeps over half of its spare blocks, or a new drive replaces it.',
    ownerIf: swapNeedsOwner,
    runbook: 'docs/runbooks/replace-a-drive.md',
  }),

  // The second branch counts the errors that a new drive brings along, whose counter has no increase
  // yet. Both branches clear within a day.
  defineRule({
    name: 'NVMeDriveMediaErrors',
    folder: 'host',
    query: [
      'count by (serial) (increase(nvme_health_media_errors_total[1d]) > 0',
      'or (nvme_health_media_errors_total > 0',
      'unless last_over_time(nvme_health_media_errors_total[1d] offset 1d)))',
    ].join(' '),
    threshold: { op: '>', value: 0 },
    for: '0m',
    eventCount: true,
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each drive finds no data it cannot correct',
    summary:
      'NVMe drive {{ $labels.serial }} on geoffcloud-ovh found data in the last day that it could not correct',
    impact: 'ZFS reads that data from the other drive, so a second fault there can lose it.',
    firstStep:
      "Run zpool status on geoffcloud-ovh, then zpool scrub on both pools, which repairs the data from the other drive. If the errors come back, follow 'Swap the drive' in docs/runbooks/replace-a-drive.md.",
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery: driveLogQuery,
    clears: 'A day passes with no new media error.',
    ownerIf: swapNeedsOwner,
    runbook: 'docs/runbooks/replace-a-drive.md',
  }),

  defineRule({
    name: 'NVMeHealthStale',
    folder: 'host',
    query: toAgeSeconds('nvme_health_last_check_timestamp_seconds'),
    threshold: { op: '>', value: 10_800 },
    for: '10m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'the drive health check reads both drives hourly, so 3 hours is three missed checks',
    summary: 'the NVMe drive health check last read both drives {{ humanizeDuration $value }} ago',
    impact: 'A worn or failing drive goes unseen.',
    firstStep:
      "Read the nvme-health unit's journal on geoffcloud-ovh. It names a drive that it cannot read, or says that one is gone, which can have failed.",
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery: '{job="journal", unit="nvme-health.service"}',
    clears: 'The check reads both drives again.',
    runbook: 'docs/runbooks/replace-a-drive.md',
  }),

  defineRule({
    name: 'ZFSPoolNotOnline',
    folder: 'host',
    query: [
      'node_zfs_zpool_state{state!="online"} == 1',
      'or absent(node_zfs_zpool_state{zpool="tank"})',
      'or absent(node_zfs_zpool_state{zpool="rpool"})',
    ].join(' '),
    threshold: { op: '>', value: 0 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'both ZFS pools on geoffcloud-ovh stay online',
    summary:
      'ZFS pool {{ $labels.zpool }} on geoffcloud-ovh {{ with $labels.state }}is {{ . }}{{ else }}has no state in the metrics{{ end }}',
    impact: "One more drive failure can lose the pool's data, imp's data among it.",
    firstStep:
      'Run zpool status on geoffcloud-ovh to find the drive. If both pools are online there, check node-exporter.',
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery: driveLogQuery,
    clears: 'The pool is online again and node-exporter reports it.',
    ownerIf: swapNeedsOwner,
    runbook: 'docs/runbooks/replace-a-drive.md',
  }),
];
