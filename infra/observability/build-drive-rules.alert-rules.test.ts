import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { buildDriveRules } from './build-drive-rules.ts';

// promtool tests the rules against series shaped like the ones that nixos/modules/nvme-health.sh
// writes and that node-exporter's zfs collector exports.
async function setupTest() {
  const temp = createTempDir('drive-alerts-');
  const config = join(temp.path, 'config');

  await mkdir(config);
  await writeFile(join(config, 'rules.json'), JSON.stringify({ groups: [buildDriveRules()] }));

  return { tempDirectory: temp.path, config };
}

test.each([
  {
    behaviour: 'asks for a new drive once a drive has used over 80% of its rated life',
    series: [{ series: 'nvme_health_life_used_ratio{serial="DRIVE-A"}', values: '0.81x40' }],
    evalTime: '20m',
    alert: 'NVMeDriveWorn',
    alerts: [
      {
        exp_labels: { severity: 'warning', serial: 'DRIVE-A' },
        exp_annotations: {
          summary:
            'NVMe drive DRIVE-A on geoffcloud-ovh has used 81% of its rated life; plan its replacement.',
          description:
            "Follow 'Swap the drive' in docs/runbooks/replace-a-drive.md. Swapping the drive needs the owner's approval.",
        },
      },
    ],
  },
  {
    behaviour: 'stays quiet on a drive at 80% of its rated life',
    series: [{ series: 'nvme_health_life_used_ratio{serial="DRIVE-A"}', values: '0.8x40' }],
    evalTime: '20m',
    alert: 'NVMeDriveWorn',
    alerts: [],
  },
  {
    behaviour: 'reports a drive that raises a critical warning',
    series: [
      { series: 'nvme_health_critical_warning{serial="DRIVE-A"}', values: '4x40' },
      { series: 'nvme_health_available_spare_ratio{serial="DRIVE-A"}', values: '1x40' },
    ],
    evalTime: '20m',
    alert: 'NVMeDriveFailing',
    alerts: [
      {
        exp_labels: { severity: 'warning', serial: 'DRIVE-A' },
        exp_annotations: {
          summary:
            'NVMe drive DRIVE-A on geoffcloud-ovh reports a critical warning or has lost over half of its spare blocks.',
          description:
            "Read journalctl -u smartd on geoffcloud-ovh for the warning's kind. A temperature warning needs no new drive. For any other: Follow 'Swap the drive' in docs/runbooks/replace-a-drive.md. Swapping the drive needs the owner's approval.",
        },
      },
    ],
  },
  {
    behaviour: 'reports a drive that has lost over half of its spare blocks',
    series: [
      { series: 'nvme_health_critical_warning{serial="DRIVE-A"}', values: '0x40' },
      { series: 'nvme_health_available_spare_ratio{serial="DRIVE-A"}', values: '0.49x40' },
    ],
    evalTime: '20m',
    alert: 'NVMeDriveFailing',
    alerts: [
      {
        exp_labels: { severity: 'warning', serial: 'DRIVE-A' },
        exp_annotations: {
          summary:
            'NVMe drive DRIVE-A on geoffcloud-ovh reports a critical warning or has lost over half of its spare blocks.',
          description:
            "Read journalctl -u smartd on geoffcloud-ovh for the warning's kind. A temperature warning needs no new drive. For any other: Follow 'Swap the drive' in docs/runbooks/replace-a-drive.md. Swapping the drive needs the owner's approval.",
        },
      },
    ],
  },
  {
    behaviour: 'clears a critical warning that the drive takes back',
    series: [
      { series: 'nvme_health_critical_warning{serial="DRIVE-A"}', values: '2x20 0x20' },
      { series: 'nvme_health_available_spare_ratio{serial="DRIVE-A"}', values: '1x40' },
    ],
    evalTime: '30m',
    alert: 'NVMeDriveFailing',
    alerts: [],
  },
  {
    behaviour: 'reports a drive that finds data it cannot correct',
    series: [{ series: 'nvme_health_media_errors_total{serial="DRIVE-A"}', values: '3x20 4x20' }],
    evalTime: '30m',
    alert: 'NVMeDriveMediaErrors',
    alerts: [
      {
        exp_labels: { severity: 'warning', serial: 'DRIVE-A' },
        exp_annotations: {
          summary:
            'NVMe drive DRIVE-A on geoffcloud-ovh found data in the last day that it could not correct.',
          description:
            "Run zpool status on geoffcloud-ovh, then zpool scrub on both pools, which repairs the data from the other drive. If the errors come back: Follow 'Swap the drive' in docs/runbooks/replace-a-drive.md. Swapping the drive needs the owner's approval.",
        },
      },
    ],
  },
  {
    behaviour: 'reports the media errors that a new drive brings along',
    series: [{ series: 'nvme_health_media_errors_total{serial="DRIVE-A"}', values: '4x40' }],
    evalTime: '30m',
    alert: 'NVMeDriveMediaErrors',
    alerts: [
      {
        exp_labels: { severity: 'warning', serial: 'DRIVE-A' },
        exp_annotations: {
          summary:
            'NVMe drive DRIVE-A on geoffcloud-ovh found data in the last day that it could not correct.',
          description:
            "Run zpool status on geoffcloud-ovh, then zpool scrub on both pools, which repairs the data from the other drive. If the errors come back: Follow 'Swap the drive' in docs/runbooks/replace-a-drive.md. Swapping the drive needs the owner's approval.",
        },
      },
    ],
  },
  {
    behaviour: 'stays quiet on old media errors a day after a gap in the metrics',
    series: [
      { series: 'nvme_health_media_errors_total{serial="DRIVE-A"}', values: '4x600 _x60 4x1500' },
    ],
    evalTime: '34h30m',
    alert: 'NVMeDriveMediaErrors',
    alerts: [],
  },
  {
    behaviour: 'stays quiet a day after the last media error',
    series: [{ series: 'nvme_health_media_errors_total{serial="DRIVE-A"}', values: '3x20 4x1600' }],
    evalTime: '26h',
    alert: 'NVMeDriveMediaErrors',
    alerts: [],
  },
  {
    behaviour: 'reports a health check that last read the drives over 3 hours ago',
    series: [{ series: 'nvme_health_last_check_timestamp_seconds', values: '0x240' }],
    evalTime: '3h15m',
    alert: 'NVMeHealthStale',
    alerts: [
      {
        exp_labels: { severity: 'warning' },
        exp_annotations: {
          summary: 'The NVMe drive health check has not read both drives for over 3 hours.',
          description:
            'Read journalctl -u nvme-health on geoffcloud-ovh. It names a drive that it cannot read, or says that one is gone, which can have failed.',
        },
      },
    ],
  },
  {
    behaviour: 'reports a health check that writes nothing',
    series: [{ series: 'up{job="node-exporter"}', values: '1x40' }],
    evalTime: '15m',
    alert: 'NVMeHealthStale',
    alerts: [
      {
        exp_labels: { severity: 'warning' },
        exp_annotations: {
          summary: 'The NVMe drive health check has not read both drives for over 3 hours.',
          description:
            'Read journalctl -u nvme-health on geoffcloud-ovh. It names a drive that it cannot read, or says that one is gone, which can have failed.',
        },
      },
    ],
  },
  {
    behaviour: 'stays quiet while the health check reads the drives',
    series: [{ series: 'nvme_health_last_check_timestamp_seconds', values: '0+60x240' }],
    evalTime: '3h15m',
    alert: 'NVMeHealthStale',
    alerts: [],
  },
  {
    behaviour: 'reports a pool that has lost a drive',
    series: [
      { series: 'node_zfs_zpool_state{state="online",zpool="tank"}', values: '0x40' },
      { series: 'node_zfs_zpool_state{state="degraded",zpool="tank"}', values: '1x40' },
      { series: 'node_zfs_zpool_state{state="online",zpool="rpool"}', values: '1x40' },
      { series: 'node_zfs_zpool_state{state="degraded",zpool="rpool"}', values: '0x40' },
    ],
    evalTime: '10m',
    alert: 'ZFSPoolNotOnline',
    alerts: [
      {
        exp_labels: { severity: 'warning', state: 'degraded', zpool: 'tank' },
        exp_annotations: {
          summary:
            'ZFS pool tank on geoffcloud-ovh is degraded, so one more drive failure can lose its data.',
          description:
            "Run zpool status on geoffcloud-ovh to find the drive. If both pools are online there, check node-exporter. For a failed drive: Follow 'Swap the drive' in docs/runbooks/replace-a-drive.md. Swapping the drive needs the owner's approval.",
        },
      },
    ],
  },
  {
    behaviour: 'stays quiet once the pool is online again',
    series: [
      { series: 'node_zfs_zpool_state{state="online",zpool="tank"}', values: '0x20 1x20' },
      { series: 'node_zfs_zpool_state{state="degraded",zpool="tank"}', values: '1x20 0x20' },
      { series: 'node_zfs_zpool_state{state="online",zpool="rpool"}', values: '1x40' },
    ],
    evalTime: '30m',
    alert: 'ZFSPoolNotOnline',
    alerts: [],
  },
  {
    behaviour: 'reports a missing data pool',
    series: [{ series: 'node_zfs_zpool_state{state="online",zpool="rpool"}', values: '1x40' }],
    evalTime: '10m',
    alert: 'ZFSPoolNotOnline',
    alerts: [
      {
        exp_labels: { severity: 'warning', zpool: 'tank' },
        exp_annotations: {
          summary: 'ZFS pool tank on geoffcloud-ovh has no state in the metrics.',
          description:
            "Run zpool status on geoffcloud-ovh to find the drive. If both pools are online there, check node-exporter. For a failed drive: Follow 'Swap the drive' in docs/runbooks/replace-a-drive.md. Swapping the drive needs the owner's approval.",
        },
      },
    ],
  },
  {
    behaviour: 'reports a missing system pool',
    series: [{ series: 'node_zfs_zpool_state{state="online",zpool="tank"}', values: '1x40' }],
    evalTime: '10m',
    alert: 'ZFSPoolNotOnline',
    alerts: [
      {
        exp_labels: { severity: 'warning', zpool: 'rpool' },
        exp_annotations: {
          summary: 'ZFS pool rpool on geoffcloud-ovh has no state in the metrics.',
          description:
            "Run zpool status on geoffcloud-ovh to find the drive. If both pools are online there, check node-exporter. For a failed drive: Follow 'Swap the drive' in docs/runbooks/replace-a-drive.md. Swapping the drive needs the owner's approval.",
        },
      },
    ],
  },
])('it $behaviour', async (row) => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.config, 'test.json'),
    JSON.stringify({
      rule_files: ['rules.json'],
      evaluation_interval: '1m',
      tests: [
        {
          interval: '1m',
          input_series: row.series,
          alert_rule_test: [
            { eval_time: row.evalTime, alertname: row.alert, exp_alerts: row.alerts },
          ],
        },
      ],
    }),
  );

  const result = await runAlertTool({
    tool: 'promtool',
    args: ['test', 'rules', 'test.json'],
    tempDirectory: ctx.tempDirectory,
    cwd: ctx.config,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '  SUCCESS\n\n', stderr: '' });
});
