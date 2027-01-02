import { topology } from '@zgeoff/cloud-topology';
import { alertHost } from './alert-host.ts';
import { defineRule } from './define-rule.ts';
import { toHostAgeSeconds } from './to-host-age-seconds.ts';
import type { WatchedRule } from './types.ts';

const swapNeedsOwner =
  'Ask the owner before replacing a drive. Include the server, the serial number and the affected pools.';

const driveLogQuery = `{job="journal", host="${alertHost}", unit=~"nvme-health.service|smartd.service"}`;

const driveRunbook =
  '{{ if $labels.host }}docs/runbooks/home-server.md{{ else }}docs/runbooks/replace-a-drive.md{{ end }}';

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
    summary: `NVMe drive {{ $labels.serial }} on ${alertHost} has used {{ $value | humanizePercentage }} of its rated life`,
    impact:
      'The drive nears the end of its rated life; when it fails, the mirrored pools lose redundancy.',
    firstStep: `Match the serial to the drive with lsblk on ${alertHost}. Confirm the affected pools with zpool status.`,
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery: driveLogQuery,
    clears: 'A new drive replaces it.',
    ownerIf: swapNeedsOwner,
    runbook: driveRunbook,
  }),

  // A healthy drive has all its spare blocks, and raises its own warning at 10% left, so half gives
  // notice before that. Each branch counts once per drive.
  defineRule({
    name: 'NVMeDriveFailing',
    folder: 'host',
    query:
      'count by (host, serial) ((nvme_health_critical_warning > 0) or (nvme_health_available_spare_ratio < 0.5))',
    threshold: { op: '>', value: 0 },
    for: '15m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'each drive raises no critical warning and keeps over half of its spare blocks',
    summary: `NVMe drive {{ $labels.serial }} on ${alertHost} reports a critical warning or has lost over half of its spare blocks`,
    impact: 'The drive may fail soon; when it does, the mirrored pools lose redundancy.',
    firstStep: `Check the warning with smartctl on ${alertHost}. Check the temperature before deciding whether to replace the drive.`,
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery: driveLogQuery,
    clears:
      'The drive takes the warning back and keeps over half of its spare blocks, or a new drive replaces it.',
    ownerIf: swapNeedsOwner,
    runbook: driveRunbook,
  }),

  // The second branch counts the errors that a new drive brings along, whose counter has no increase
  // yet. Both branches clear within a day.
  defineRule({
    name: 'NVMeDriveMediaErrors',
    folder: 'host',
    query: [
      'count by (host, serial) (increase(nvme_health_media_errors_total[1d]) > 0',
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
    summary: `NVMe drive {{ $labels.serial }} on ${alertHost} found data in the last day that it could not correct`,
    impact: 'ZFS reads that data from the other drive, so a second fault there can lose it.',
    firstStep: `Run zpool status on ${alertHost} and check which pools report errors on this drive. Confirm the serial before planning a replacement.`,
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery: driveLogQuery,
    clears: 'A day passes with no new media error.',
    ownerIf: swapNeedsOwner,
    runbook: driveRunbook,
  }),

  defineRule({
    name: 'NVMeHealthStale',
    folder: 'host',
    query: toHostAgeSeconds('nvme_health_last_check_timestamp_seconds'),
    threshold: { op: '>', value: 10_800 },
    for: '10m',
    noData: 'alerting',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: 'the drive health check reads both drives hourly, so 3 hours is three missed checks',
    summary:
      'the NVMe drive health check{{ with $labels.host }} on {{ . }}{{ end }} last read both drives {{ humanizeDuration $value }} ago',
    impact: 'A worn or failing drive goes unseen.',
    firstStep: `Read the nvme-health unit's journal on ${alertHost}. It names a drive that it cannot read, or says that one is gone, which can have failed.`,
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery: `{job="journal", host="${alertHost}", unit="nvme-health.service"}`,
    clears: 'The check reads both drives again.',
    runbook: driveRunbook,
  }),

  defineRule({
    name: 'ZFSPoolNotOnline',
    folder: 'host',
    query: [
      'node_zfs_zpool_state{state!="online"} == 1',
      'or absent(node_zfs_zpool_state{host!="geoffcloud-home",zpool="tank"})',
      ...topology.homeCopy.pools.map(
        (pool) =>
          `or (absent(node_zfs_zpool_state{host="geoffcloud-home",zpool="${pool}"}) and on (host) (up{job="node-exporter",host="geoffcloud-home"} == 1))`,
      ),
      'or absent(node_zfs_zpool_state{host!="geoffcloud-home",zpool="rpool"})',
    ].join(' '),
    threshold: { op: '>', value: 0 },
    for: '5m',
    noData: 'ok',
    acts: 'agent',
    repo: 'zgeoff/cloud',
    target: `all ZFS pools on ${alertHost} stay online`,
    summary: `ZFS pool {{ $labels.zpool }} on ${alertHost} {{ with $labels.state }}is {{ . }}{{ else }}has no state in the metrics{{ end }}`,
    impact:
      "A degraded mirror has lost redundancy. The home server's bulk pool has only one drive.",
    firstStep: `Run zpool status on ${alertHost} to find the drive. If all pools are online there, check node-exporter.`,
    dashboard: 'General / Node Exporter / Nodes / Disk I/O',
    logQuery: driveLogQuery,
    clears: 'The pool is online again and node-exporter reports it.',
    ownerIf: swapNeedsOwner,
    runbook: driveRunbook,
  }),
];
