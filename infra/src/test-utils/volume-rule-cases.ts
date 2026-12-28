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
        values: '40000000000-39000000x500',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="/dev/zd0", fstype="ext4", mountpoint="/var/lib/rancher"}',
        values: '105492529152x500',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="/dev/zd0", fstype="ext4", mountpoint="/var/lib/rancher"}',
        values: '0x500',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="/dev/zd0", fstype="ext4", mountpoint="/etc/rancher"}',
        values: '40000000000-39000000x500',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="/dev/zd0", fstype="ext4", mountpoint="/etc/rancher"}',
        values: '105492529152x500',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="/dev/zd0", fstype="ext4", mountpoint="/etc/rancher"}',
        values: '0x500',
      },
      {
        series:
          'kubelet_volume_stats_available_bytes{job="kubelet", namespace="observability", persistentvolumeclaim="prometheus-0"}',
        values: '40000000000-39000000x500',
      },
      {
        series:
          'kubelet_volume_stats_capacity_bytes{job="kubelet", namespace="observability", persistentvolumeclaim="prometheus-0"}',
        values: '105492529152x500',
      },
      {
        series:
          'kubelet_volume_stats_available_bytes{job="kubelet", namespace="observability", persistentvolumeclaim="storage-loki-0"}',
        values: '40000000000-39000000x500',
      },
      {
        series:
          'kubelet_volume_stats_capacity_bytes{job="kubelet", namespace="observability", persistentvolumeclaim="storage-loki-0"}',
        values: '105492529152x500',
      },
      {
        series:
          'kubelet_volume_stats_available_bytes{job="apiserver", namespace="default", persistentvolumeclaim="prometheus-0"}',
        values: '40000000000-39000000x500',
      },
      {
        series:
          'kubelet_volume_stats_capacity_bytes{job="apiserver", namespace="default", persistentvolumeclaim="prometheus-0"}',
        values: '105492529152x500',
      },
      {
        series:
          'kubelet_volume_stats_available_bytes{job="apiserver", namespace="default", persistentvolumeclaim="storage-loki-0"}',
        values: '40000000000-39000000x500',
      },
      {
        series:
          'kubelet_volume_stats_capacity_bytes{job="apiserver", namespace="default", persistentvolumeclaim="storage-loki-0"}',
        values: '105492529152x500',
      },
    ],
    evalTime: '40h',
    alerts: [
      {
        labels: { volume: '/var/lib/rancher', ...cloud },
        annotations: {
          summary:
            '/var/lib/rancher on geoffcloud-ovh is 79.83% full, and has under 10% free or fills within 2 days',
        },
      },
    ],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'fires',
    behaviour: 'fires once for a pool with under 10% free, though three mounts show it',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '30000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '30000524288x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '0x30',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '30000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '30000524288x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '0x30',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '30000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '30545000000x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '0x30',
      },
    ],
    evalTime: '20m',
    alerts: [
      {
        labels: { volume: 'ZFS pool tank', ...cloud },
        annotations: {
          summary:
            'ZFS pool tank on geoffcloud-ovh is 92.16% full, and has under 10% free or fills within 2 days',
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
        values: '200000000000-300000000x400',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '200000524288-300000000x400',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '0x500',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '200000000000-300000000x400',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '200000524288-300000000x400',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '0x500',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '200000000000-300000000x400',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '200545000000-300000000x400',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '0x500',
      },
    ],
    evalTime: '30h',
    alerts: [
      {
        labels: { volume: 'ZFS pool tank', ...cloud },
        annotations: {
          summary:
            'ZFS pool tank on geoffcloud-ovh is 75.97% full, and has under 10% free or fills within 2 days',
        },
      },
    ],
  },

  // tank's free space at each hour from 26 December 2026, held for the hour
  {
    rule: 'VolumeFillingUp',
    outcome: 'clears',
    behaviour: 'stays quiet while the free space of a pool swings between 86 and 144 GB',
    interval: '5m',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values:
          '135000000000x11 144000000000x11 144000000000x11 144000000000x11 143000000000x11 130000000000x11 141000000000x11 138000000000x11 138000000000x11 135000000000x11 138000000000x11 135000000000x11 138000000000x11 136000000000x11 136000000000x11 136000000000x11 136000000000x11 136000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 133000000000x11 127000000000x11 121000000000x11 115000000000x11 115000000000x11 106000000000x11 101000000000x11 101000000000x11 101000000000x11 93000000000x11 91000000000x11 94000000000x11 112000000000x11 113000000000x11 112000000000x11 112000000000x11 120000000000x11 114000000000x11 121000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 118000000000x11 119000000000x11 120000000000x11 86000000000x11 118000000000x11 116000000000x11 113000000000x11 99000000000x11 101000000000x11 98000000000x11',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values:
          '135000524288x11 144000524288x11 144000524288x11 144000524288x11 143000524288x11 130000524288x11 141000524288x11 138000524288x11 138000524288x11 135000524288x11 138000524288x11 135000524288x11 138000524288x11 136000524288x11 136000524288x11 136000524288x11 136000524288x11 136000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 133000524288x11 127000524288x11 121000524288x11 115000524288x11 115000524288x11 106000524288x11 101000524288x11 101000524288x11 101000524288x11 93000524288x11 91000524288x11 94000524288x11 112000524288x11 113000524288x11 112000524288x11 112000524288x11 120000524288x11 114000524288x11 121000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 118000524288x11 119000524288x11 120000524288x11 86000524288x11 118000524288x11 116000524288x11 113000524288x11 99000524288x11 101000524288x11 98000524288x11',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '0x719',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values:
          '135000000000x11 144000000000x11 144000000000x11 144000000000x11 143000000000x11 130000000000x11 141000000000x11 138000000000x11 138000000000x11 135000000000x11 138000000000x11 135000000000x11 138000000000x11 136000000000x11 136000000000x11 136000000000x11 136000000000x11 136000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 133000000000x11 127000000000x11 121000000000x11 115000000000x11 115000000000x11 106000000000x11 101000000000x11 101000000000x11 101000000000x11 93000000000x11 91000000000x11 94000000000x11 112000000000x11 113000000000x11 112000000000x11 112000000000x11 120000000000x11 114000000000x11 121000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 118000000000x11 119000000000x11 120000000000x11 86000000000x11 118000000000x11 116000000000x11 113000000000x11 99000000000x11 101000000000x11 98000000000x11',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values:
          '135000524288x11 144000524288x11 144000524288x11 144000524288x11 143000524288x11 130000524288x11 141000524288x11 138000524288x11 138000524288x11 135000524288x11 138000524288x11 135000524288x11 138000524288x11 136000524288x11 136000524288x11 136000524288x11 136000524288x11 136000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 134000524288x11 133000524288x11 127000524288x11 121000524288x11 115000524288x11 115000524288x11 106000524288x11 101000524288x11 101000524288x11 101000524288x11 93000524288x11 91000524288x11 94000524288x11 112000524288x11 113000524288x11 112000524288x11 112000524288x11 120000524288x11 114000524288x11 121000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 123000524288x11 118000524288x11 119000524288x11 120000524288x11 86000524288x11 118000524288x11 116000524288x11 113000524288x11 99000524288x11 101000524288x11 98000524288x11',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/atc-daemon-secrets"}',
        values: '0x719',
      },
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values:
          '135000000000x11 144000000000x11 144000000000x11 144000000000x11 143000000000x11 130000000000x11 141000000000x11 138000000000x11 138000000000x11 135000000000x11 138000000000x11 135000000000x11 138000000000x11 136000000000x11 136000000000x11 136000000000x11 136000000000x11 136000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 134000000000x11 133000000000x11 127000000000x11 121000000000x11 115000000000x11 115000000000x11 106000000000x11 101000000000x11 101000000000x11 101000000000x11 93000000000x11 91000000000x11 94000000000x11 112000000000x11 113000000000x11 112000000000x11 112000000000x11 120000000000x11 114000000000x11 121000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 123000000000x11 118000000000x11 119000000000x11 120000000000x11 86000000000x11 118000000000x11 116000000000x11 113000000000x11 99000000000x11 101000000000x11 98000000000x11',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values:
          '135545000000x11 144545000000x11 144545000000x11 144545000000x11 143545000000x11 130545000000x11 141545000000x11 138545000000x11 138545000000x11 135545000000x11 138545000000x11 135545000000x11 138545000000x11 136545000000x11 136545000000x11 136545000000x11 136545000000x11 136545000000x11 134545000000x11 134545000000x11 134545000000x11 134545000000x11 134545000000x11 134545000000x11 133545000000x11 127545000000x11 121545000000x11 115545000000x11 115545000000x11 106545000000x11 101545000000x11 101545000000x11 101545000000x11 93545000000x11 91545000000x11 94545000000x11 112545000000x11 113545000000x11 112545000000x11 112545000000x11 120545000000x11 114545000000x11 121545000000x11 123545000000x11 123545000000x11 123545000000x11 123545000000x11 123545000000x11 123545000000x11 123545000000x11 118545000000x11 119545000000x11 120545000000x11 86545000000x11 118545000000x11 116545000000x11 113545000000x11 99545000000x11 101545000000x11 98545000000x11',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="tank/cloud/imp-db-backups", fstype="zfs", mountpoint="/var/lib/tank-cloud/imp-db-backups"}',
        values: '0x719',
      },
    ],
    evalTime: '30h',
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
    outcome: 'fires',
    behaviour: 'fires for a dataset near its quota while its pool has room',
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
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="tank/cloud/host-secrets", fstype="zfs", mountpoint="/var/lib/tank-cloud/host-secrets"}',
        values: '100000000000x30',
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
    outcome: 'clears',
    behaviour: 'stays quiet for a disk half free that is not growing',
    interval: '5m',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="/dev/sda1", fstype="ext4", mountpoint="/srv/media"}',
        values: '50000000000x600',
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
    evalTime: '26h',
    alerts: [],
  },
  {
    rule: 'VolumeFillingUp',
    outcome: 'clears',
    behaviour: 'stays quiet for a read-only disk with 5% free',
    series: [
      {
        series:
          'node_filesystem_avail_bytes{job="node-exporter", device="/dev/sdb1", fstype="ext4", mountpoint="/mnt/archive"}',
        values: '5000000000x30',
      },
      {
        series:
          'node_filesystem_size_bytes{job="node-exporter", device="/dev/sdb1", fstype="ext4", mountpoint="/mnt/archive"}',
        values: '100000000000x30',
      },
      {
        series:
          'node_filesystem_readonly{job="node-exporter", device="/dev/sdb1", fstype="ext4", mountpoint="/mnt/archive"}',
        values: '1x30',
      },
    ],
    evalTime: '20m',
    alerts: [],
  },
];
