import type { GrafanaRuleCase } from './types.ts';

const cloud = { acts: 'agent', repo: 'zgeoff/cloud' };

// The promtool cases of VolumeFillingUp, with samples 5 minutes apart in a case that spans hours,
// because promtool drops a sample older than that.
export const volumeRuleCases: readonly GrafanaRuleCase[] = [
  // the shape of /var/lib/rancher from 24 December 2026: about 11 GB less free each day
  {
    rule: 'VolumeFillingUp',
    outcome: 'fires',
    behaviour:
      'fires once for a disk that fills within 2 days, though its bind mount and four claims show it too',
    interval: '5m',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="/dev/zd0", fstype="ext4", mountpoint="/var/lib/rancher"}',
        values: '44000000000-39000000x600',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="/dev/zd0", fstype="ext4", mountpoint="/var/lib/rancher"}',
        values: '105492529152x600',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="/dev/zd0", fstype="ext4", mountpoint="/var/lib/rancher"}',
        values: '0x600',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="/dev/zd0", fstype="ext4", mountpoint="/etc/rancher"}',
        values: '44000000000-39000000x600',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="/dev/zd0", fstype="ext4", mountpoint="/etc/rancher"}',
        values: '105492529152x600',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="/dev/zd0", fstype="ext4", mountpoint="/etc/rancher"}',
        values: '0x600',
      },
      {
        series:
          'kubelet_volume_stats_available_bytes{job="kubelet", namespace="observability", persistentvolumeclaim="prometheus-0"}',
        values: '44000000000-39000000x600',
      },
      {
        series:
          'kubelet_volume_stats_capacity_bytes{job="kubelet", namespace="observability", persistentvolumeclaim="prometheus-0"}',
        values: '105492529152x600',
      },
      {
        series:
          'kubelet_volume_stats_available_bytes{job="kubelet", namespace="observability", persistentvolumeclaim="storage-loki-0"}',
        values: '44000000000-39000000x600',
      },
      {
        series:
          'kubelet_volume_stats_capacity_bytes{job="kubelet", namespace="observability", persistentvolumeclaim="storage-loki-0"}',
        values: '105492529152x600',
      },
      {
        series:
          'kubelet_volume_stats_available_bytes{job="apiserver", namespace="default", persistentvolumeclaim="prometheus-0"}',
        values: '44000000000-39000000x600',
      },
      {
        series:
          'kubelet_volume_stats_capacity_bytes{job="apiserver", namespace="default", persistentvolumeclaim="prometheus-0"}',
        values: '105492529152x600',
      },
      {
        series:
          'kubelet_volume_stats_available_bytes{job="apiserver", namespace="default", persistentvolumeclaim="storage-loki-0"}',
        values: '44000000000-39000000x600',
      },
      {
        series:
          'kubelet_volume_stats_capacity_bytes{job="apiserver", namespace="default", persistentvolumeclaim="storage-loki-0"}',
        values: '105492529152x600',
      },
    ],
    evalTime: '49h',
    alerts: [
      {
        labels: { volume: '/var/lib/rancher', ...cloud },
        annotations: {
          summary:
            '/var/lib/rancher on geoffcloud-ovh is 80.03% full, and has under 10% free or fills within 2 days',
        },
      },
    ],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'fires',
    behaviour: 'fires once for a pool that drains without a rise',
    interval: '5m',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '250000000000-300000000x600',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '250000524288-300000000x600',
      },
    ],
    evalTime: '49h',
    alerts: [
      {
        labels: { volume: 'ZFS pool tank', ...cloud },
        annotations: {
          summary:
            'ZFS pool tank on geoffcloud-ovh is 80.78% full, and has under 10% free or fills within 2 days',
        },
      },
    ],
  },

  // tank's free space at each hour from 25 December 2026, held for the hour
  {
    rule: 'VolumeFillingUp',
    outcome: 'clears',
    behaviour: 'stays quiet when the free space of a pool falls from 144 to 91 GB as it swings',
    interval: '5m',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values:
          '183000000000x11 187000000000x11 187000000000x11 187000000000x11 187000000000x11 187000000000x11 143000000000x11 144000000000x11 142000000000x11 142000000000x11 97000000000x11 133000000000x11 133000000000x11 128000000000x11 133000000000x11 135000000000x11 135000000000x11 135000000000x11 144000000000x11 144000000000x11 144000000000x11 143000000000x11 130000000000x11 141000000000x11 138000000000x11 138000000000x11 135000000000x11 138000000000x11 135000000000x11 138000000000x11 136000000000x11 136000000000x11 136000000000x11 136000000000x11 136000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 133000000000x11 127000000000x11 121000000000x11 115000000000x11 115000000000x11 106000000000x11 101000000000x11 101000000000x11 101000000000x11 93000000000x11 91000000000x11 94000000000x11 112000000000x11 113000000000x11 112000000000x11 112000000000x11 120000000000x11',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values:
          '183000524288x11 187000524288x11 187000524288x11 187000524288x11 187000524288x11 187000524288x11 143000524288x11 144000524288x11 142000524288x11 142000524288x11 97000524288x11 133000524288x11 133000524288x11 128000524288x11 133000524288x11 135000524288x11 135000524288x11 135000524288x11 144000524288x11 144000524288x11 144000524288x11 143000524288x11 130000524288x11 141000524288x11 138000524288x11 138000524288x11 135000524288x11 138000524288x11 135000524288x11 138000524288x11 136000524288x11 136000524288x11 136000524288x11 136000524288x11 136000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 133000524288x11 127000524288x11 121000524288x11 115000524288x11 115000524288x11 106000524288x11 101000524288x11 101000524288x11 101000524288x11 93000524288x11 91000524288x11 94000524288x11 112000524288x11 113000524288x11 112000524288x11 112000524288x11 120000524288x11',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '0x719',
      },
    ],
    evalTime: '50h',
    alerts: [],
  },

  // tank from 26 December 2026, up to the growth of /var/lib/rancher on 28 December
  {
    rule: 'VolumeFillingUp',
    outcome: 'clears',
    behaviour: 'stays quiet after a volume takes 40 GB from a pool in one step',
    interval: '5m',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values:
          '136000000000x11 136000000000x11 136000000000x11 136000000000x11 136000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 133000000000x11 128000000000x11 121000000000x11 119000000000x11 112000000000x11 107000000000x11 101000000000x11 101000000000x11 99000000000x11 96000000000x11 96000000000x11 93000000000x11 112000000000x11 112000000000x11 112000000000x11 123000000000x11 122000000000x11 113000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 121000000000x11 119000000000x11 121000000000x11 120000000000x11 86000000000x11 120000000000x11 108000000000x11 115000000000x11 102000000000x11 98000000000x11 103000000000x11 99000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11 57000000000x11',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values:
          '136000524288x11 136000524288x11 136000524288x11 136000524288x11 136000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 133000524288x11 128000524288x11 121000524288x11 119000524288x11 112000524288x11 107000524288x11 101000524288x11 101000524288x11 99000524288x11 96000524288x11 96000524288x11 93000524288x11 112000524288x11 112000524288x11 112000524288x11 123000524288x11 122000524288x11 113000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 121000524288x11 119000524288x11 121000524288x11 120000524288x11 86000524288x11 120000524288x11 108000524288x11 115000524288x11 102000524288x11 98000524288x11 103000524288x11 99000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11 57000524288x11',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '0x899',
      },
    ],
    evalTime: '64h',
    alerts: [],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'clears',
    behaviour: 'stays quiet for a disk that would fill in 4 days',
    interval: '5m',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '50000000000-29000000x600',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '100000000000x600',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '0x600',
      },
    ],
    evalTime: '49h',
    alerts: [],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'clears',
    behaviour: 'stays quiet for a disk that fell for 12 hours and has no older samples',
    interval: '5m',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '50000000000-150000000x144',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '100000000000x144',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '0x144',
      },
    ],
    evalTime: '12h',
    alerts: [],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'fires',
    behaviour: 'fires for a disk with under 10% free whose free space rises',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '5000000000+1000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '100000000000x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '0x30',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: { volume: '/srv/media', ...cloud },
        annotations: {
          summary:
            '/srv/media on geoffcloud-ovh is 94.98% full, and has under 10% free or fills within 2 days',
        },
      },
    ],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'clears',
    behaviour: 'stays quiet for a disk with under 10% free for 14 minutes',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '5000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '100000000000x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '0x30',
      },
    ],
    evalTime: '14m',
    alerts: [],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'clears',
    behaviour: 'stays quiet for a read-only disk and a read-only dataset with a quota',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '5000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '100000000000x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '1x30',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/git-mirror", fstype="zfs", mountpoint="/var/lib/git-mirror"}',
        values: '1000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/git-mirror", fstype="zfs", mountpoint="/var/lib/git-mirror"}',
        values: '12884901888x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/git-mirror", fstype="zfs", mountpoint="/var/lib/git-mirror"}',
        values: '1x30',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '100000000000x30',
      },
    ],
    evalTime: '20m',
    alerts: [],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'fires',
    behaviour:
      'fires once for a pool with under 10% free, though three mounts and a dataset with a quota show it',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '200000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '200524288x30',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '200000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '200524288x30',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '200000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '745000000x30',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/git-mirror", fstype="zfs", mountpoint="/var/lib/git-mirror"}',
        values: '200000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/git-mirror", fstype="zfs", mountpoint="/var/lib/git-mirror"}',
        values: '2347483648x30',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: { volume: 'ZFS pool tank', ...cloud },
        annotations: {
          summary:
            'ZFS pool tank on geoffcloud-ovh is 99.95% full, and has under 10% free or fills within 2 days',
        },
      },
    ],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'fires',
    behaviour: 'fires for a dataset near its quota while its pool has room',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '100000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '100000524288x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '0x30',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '100000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '100000524288x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '0x30',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '100000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '100545000000x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '0x30',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/git-mirror", fstype="zfs", mountpoint="/var/lib/git-mirror"}',
        values: '1000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/git-mirror", fstype="zfs", mountpoint="/var/lib/git-mirror"}',
        values: '12884901888x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/git-mirror", fstype="zfs", mountpoint="/var/lib/git-mirror"}',
        values: '0x30',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: { volume: '/var/lib/git-mirror', ...cloud },
        annotations: {
          summary:
            '/var/lib/git-mirror on geoffcloud-ovh is 92.24% full, and has under 10% free or fills within 2 days',
        },
      },
    ],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'fires',
    behaviour:
      'fires for a dataset near its quota, and not for its pool, when no other dataset reports',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/git-mirror", fstype="zfs", mountpoint="/var/lib/git-mirror"}',
        values: '1000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/git-mirror", fstype="zfs", mountpoint="/var/lib/git-mirror"}',
        values: '12884901888x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/git-mirror", fstype="zfs", mountpoint="/var/lib/git-mirror"}',
        values: '0x30',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: { volume: '/var/lib/git-mirror', ...cloud },
        annotations: {
          summary:
            '/var/lib/git-mirror on geoffcloud-ovh is 92.24% full, and has under 10% free or fills within 2 days',
        },
      },
    ],
  },
];
