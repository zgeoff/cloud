import type { GrafanaRuleCase } from './types.ts';

const cloud = { acts: 'agent', repo: 'zgeoff/cloud' };

const failingSummary =
  'NVMe drive DRIVE-A on geoffcloud-ovh reports a critical warning or has lost over half of its spare blocks';

const mediaErrorsSummary =
  'NVMe drive DRIVE-A on geoffcloud-ovh found data in the last day that it could not correct';

// The promtool cases of the drive rules, over series shaped like the ones that
// nixos/modules/nvme-health.sh writes and that node-exporter's zfs collector exports.
export const driveRuleCases: readonly GrafanaRuleCase[] = [
  {
    rule: 'NVMeDriveWorn',
    outcome: 'fires',
    behaviour: 'fires once a drive has used over 80% of its rated life',
    series: [{ series: 'nvme_health_life_used_ratio{serial="DRIVE-A"}', values: '0.81x40' }],
    evalTime: '20m',
    alerts: [
      {
        labels: { serial: 'DRIVE-A', ...cloud },
        annotations: {
          summary: 'NVMe drive DRIVE-A on geoffcloud-ovh has used 81% of its rated life',
        },
      },
    ],
  },
  {
    rule: 'NVMeDriveWorn',
    outcome: 'clears',
    behaviour: 'stays quiet on a drive at 80% of its rated life',
    series: [{ series: 'nvme_health_life_used_ratio{serial="DRIVE-A"}', values: '0.8x40' }],
    evalTime: '20m',
    alerts: [],
  },

  {
    rule: 'NVMeDriveFailing',
    outcome: 'fires',
    behaviour: 'fires on a drive that raises a critical warning',
    series: [
      { series: 'nvme_health_critical_warning{serial="DRIVE-A"}', values: '4x40' },
      { series: 'nvme_health_available_spare_ratio{serial="DRIVE-A"}', values: '1x40' },
    ],
    evalTime: '20m',
    alerts: [{ labels: { serial: 'DRIVE-A', ...cloud }, annotations: { summary: failingSummary } }],
  },
  {
    rule: 'NVMeDriveFailing',
    outcome: 'fires',
    behaviour: 'fires once per drive that both warns and has lost over half of its spare blocks',
    series: [
      { series: 'nvme_health_critical_warning{serial="DRIVE-A"}', values: '1x40' },
      { series: 'nvme_health_available_spare_ratio{serial="DRIVE-A"}', values: '0.05x40' },
    ],
    evalTime: '20m',
    alerts: [{ labels: { serial: 'DRIVE-A', ...cloud }, annotations: { summary: failingSummary } }],
  },
  {
    rule: 'NVMeDriveFailing',
    outcome: 'fires',
    behaviour: 'fires on a drive that has lost over half of its spare blocks',
    series: [
      { series: 'nvme_health_critical_warning{serial="DRIVE-A"}', values: '0x40' },
      { series: 'nvme_health_available_spare_ratio{serial="DRIVE-A"}', values: '0.49x40' },
    ],
    evalTime: '20m',
    alerts: [{ labels: { serial: 'DRIVE-A', ...cloud }, annotations: { summary: failingSummary } }],
  },
  {
    rule: 'NVMeDriveFailing',
    outcome: 'clears',
    behaviour: 'clears a critical warning that the drive takes back',
    series: [
      { series: 'nvme_health_critical_warning{serial="DRIVE-A"}', values: '2x20 0x20' },
      { series: 'nvme_health_available_spare_ratio{serial="DRIVE-A"}', values: '1x40' },
    ],
    evalTime: '30m',
    alerts: [],
  },

  {
    rule: 'NVMeDriveMediaErrors',
    outcome: 'fires',
    behaviour: 'fires on a drive that finds data it cannot correct',
    series: [{ series: 'nvme_health_media_errors_total{serial="DRIVE-A"}', values: '3x20 4x20' }],
    evalTime: '30m',
    alerts: [
      { labels: { serial: 'DRIVE-A', ...cloud }, annotations: { summary: mediaErrorsSummary } },
    ],
  },
  {
    rule: 'NVMeDriveMediaErrors',
    outcome: 'fires',
    behaviour: 'fires on the media errors that a new drive brings along',
    series: [{ series: 'nvme_health_media_errors_total{serial="DRIVE-A"}', values: '4x40' }],
    evalTime: '30m',
    alerts: [
      { labels: { serial: 'DRIVE-A', ...cloud }, annotations: { summary: mediaErrorsSummary } },
    ],
  },
  {
    rule: 'NVMeDriveMediaErrors',
    outcome: 'clears',
    behaviour: 'stays quiet on old media errors a day after a gap in the metrics',
    series: [
      { series: 'nvme_health_media_errors_total{serial="DRIVE-A"}', values: '4x600 _x60 4x1500' },
    ],
    evalTime: '34h30m',
    alerts: [],
  },
  {
    rule: 'NVMeDriveMediaErrors',
    outcome: 'clears',
    behaviour: 'clears a day after the last media error',
    series: [{ series: 'nvme_health_media_errors_total{serial="DRIVE-A"}', values: '3x20 4x1600' }],
    evalTime: '26h',
    alerts: [],
  },

  {
    rule: 'NVMeHealthStale',
    outcome: 'fires',
    behaviour: 'detects a lost home timer file while the other server still reports',
    series: [
      { series: 'up{job="node-exporter",host="geoffcloud-home"}', values: '1x240' },
      { series: 'nvme_health_last_check_timestamp_seconds', values: '0+60x240' },
    ],
    evalTime: '3h15m',
    alerts: [
      {
        labels: { ...cloud, host: 'geoffcloud-home' },
        annotations: {
          summary:
            'the NVMe drive health check on geoffcloud-home last read both drives 3h 15m 0s ago',
        },
      },
    ],
  },
  {
    rule: 'NVMeHealthStale',
    outcome: 'fires',
    behaviour: 'fires when the health check last read the drives over 3 hours ago',
    series: [{ series: 'nvme_health_last_check_timestamp_seconds', values: '0x240' }],
    evalTime: '3h15m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: 'the NVMe drive health check last read both drives 3h 15m 0s ago',
        },
      },
    ],
  },
  {
    rule: 'NVMeHealthStale',
    outcome: 'fires',
    behaviour: 'fires when the health check has never written its metric',
    series: [{ series: 'up{job="node-exporter"}', values: '1x240' }],
    evalTime: '3h15m',
    alerts: [
      {
        labels: cloud,
        annotations: {
          summary: 'the NVMe drive health check last read both drives 3h 15m 0s ago',
        },
      },
    ],
  },
  {
    rule: 'NVMeHealthStale',
    outcome: 'clears',
    behaviour: 'stays quiet while the health check reads the drives',
    series: [{ series: 'nvme_health_last_check_timestamp_seconds', values: '0+60x240' }],
    evalTime: '3h15m',
    alerts: [],
  },

  {
    rule: 'ZFSPoolNotOnline',
    outcome: 'fires',
    behaviour: 'fires on a pool that has lost a drive',
    series: [
      { series: 'node_zfs_zpool_state{state="online",zpool="tank"}', values: '0x40' },
      { series: 'node_zfs_zpool_state{state="degraded",zpool="tank"}', values: '1x40' },
      { series: 'node_zfs_zpool_state{state="online",zpool="rpool"}', values: '1x40' },
      { series: 'node_zfs_zpool_state{state="degraded",zpool="rpool"}', values: '0x40' },
    ],
    evalTime: '10m',
    alerts: [
      {
        labels: { state: 'degraded', zpool: 'tank', ...cloud },
        annotations: { summary: 'ZFS pool tank on geoffcloud-ovh is degraded' },
      },
    ],
  },
  {
    rule: 'ZFSPoolNotOnline',
    outcome: 'fires',
    behaviour: 'fires on a missing data pool',
    series: [{ series: 'node_zfs_zpool_state{state="online",zpool="rpool"}', values: '1x40' }],
    evalTime: '10m',
    alerts: [
      {
        labels: { zpool: 'tank', ...cloud },
        annotations: { summary: 'ZFS pool tank on geoffcloud-ovh has no state in the metrics' },
      },
    ],
  },
  {
    rule: 'ZFSPoolNotOnline',
    outcome: 'fires',
    behaviour: 'fires on a missing system pool',
    series: [{ series: 'node_zfs_zpool_state{state="online",zpool="tank"}', values: '1x40' }],
    evalTime: '10m',
    alerts: [
      {
        labels: { zpool: 'rpool', ...cloud },
        annotations: { summary: 'ZFS pool rpool on geoffcloud-ovh has no state in the metrics' },
      },
    ],
  },
  {
    rule: 'ZFSPoolNotOnline',
    outcome: 'clears',
    behaviour: 'clears once the pool is online again',
    series: [
      { series: 'node_zfs_zpool_state{state="online",zpool="tank"}', values: '0x20 1x20' },
      { series: 'node_zfs_zpool_state{state="degraded",zpool="tank"}', values: '1x20 0x20' },
      { series: 'node_zfs_zpool_state{state="online",zpool="rpool"}', values: '1x40' },
    ],
    evalTime: '30m',
    alerts: [],
  },
];
