import type { AlertRuleGroup } from './build-alert-rules.ts';

const replaceDriveStep =
  "Follow 'Swap the drive' in docs/runbooks/replace-a-drive.md. Swapping the drive needs the owner's approval.";

// The host's two NVMe drives mirror each other, so one can fail with no data lost and no rule here is
// critical. An hourly host timer (nixos/modules/nvme-health.nix) writes the drives' health, and
// node-exporter reads the pools' state.
export function buildDriveRules(): AlertRuleGroup {
  return {
    name: 'geoff-cloud-drives',
    rules: [
      {
        // replace a drive by 80% of the writes its maker rates it for, which leaves time to plan it
        alert: 'NVMeDriveWorn',
        expr: 'nvme_health_life_used_ratio > 0.8',
        for: '15m',
        labels: { severity: 'warning' },
        annotations: {
          summary:
            'NVMe drive {{ $labels.serial }} on geoffcloud-ovh has used {{ $value | humanizePercentage }} of its rated life; plan its replacement.',
          description: replaceDriveStep,
        },
      },
      {
        // A healthy drive has all its spare blocks, and raises its own warning at 10% left, so half
        // gives notice before that.
        alert: 'NVMeDriveFailing',
        expr: 'nvme_health_critical_warning > 0 or nvme_health_available_spare_ratio < 0.5',
        for: '15m',
        labels: { severity: 'warning' },
        annotations: {
          summary:
            'NVMe drive {{ $labels.serial }} on geoffcloud-ovh reports a critical warning or has lost over half of its spare blocks.',
          description: `Read journalctl -u smartd on geoffcloud-ovh for the warning's kind. A temperature warning needs no new drive. For any other: ${replaceDriveStep}`,
        },
      },
      {
        // The second half counts the errors that a new drive brings along, whose counter has no
        // increase yet. Both halves clear within a day.
        alert: 'NVMeDriveMediaErrors',
        expr: 'increase(nvme_health_media_errors_total[1d]) > 0 or (nvme_health_media_errors_total > 0 unless last_over_time(nvme_health_media_errors_total[1d] offset 1d))',
        for: '0m',
        labels: { severity: 'warning' },
        annotations: {
          summary:
            'NVMe drive {{ $labels.serial }} on geoffcloud-ovh found data in the last day that it could not correct.',
          description: `Run zpool status on geoffcloud-ovh, then zpool scrub on both pools, which repairs the data from the other drive. If the errors come back: ${replaceDriveStep}`,
        },
      },
      {
        alert: 'NVMeHealthStale',
        expr: 'time() - nvme_health_last_check_timestamp_seconds > 10800 or absent(nvme_health_last_check_timestamp_seconds)',
        for: '10m',
        labels: { severity: 'warning' },
        annotations: {
          summary: 'The NVMe drive health check has not read both drives for over 3 hours.',
          description:
            'Read journalctl -u nvme-health on geoffcloud-ovh. It names a drive that it cannot read, or says that one is gone, which can have failed.',
        },
      },
      {
        alert: 'ZFSPoolNotOnline',
        expr: 'node_zfs_zpool_state{state!="online"} == 1 or absent(node_zfs_zpool_state{zpool="tank"}) or absent(node_zfs_zpool_state{zpool="rpool"})',
        for: '5m',
        labels: { severity: 'warning' },
        annotations: {
          summary:
            'ZFS pool {{ $labels.zpool }} on geoffcloud-ovh {{ with $labels.state }}is {{ . }}, so one more drive failure can lose its data{{ else }}has no state in the metrics{{ end }}.',
          description: `Run zpool status on geoffcloud-ovh to find the drive. If both pools are online there, check node-exporter. For a failed drive: ${replaceDriveStep}`,
        },
      },
    ],
  };
}
