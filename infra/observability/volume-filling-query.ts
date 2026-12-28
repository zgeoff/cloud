// Bind mounts under /etc show a disk that another mount point already shows, and tmpfs is memory.
const disks = 'job="node-exporter", fstype!~"zfs|tmpfs|ramfs", mountpoint!~"/etc/.+"';

// A dataset with a quota can fill while its pool has room, so each one counts as a disk of its own.
// Add every dataset that gets a quota and is mounted on the host.
const quotaDatasets = 'job="node-exporter", device=~"tank/git-mirror"';
const datasets = 'job="node-exporter", fstype="zfs"';

// node-exporter reports no size for a pool. Each figure adds up `zfs list -Hp -o used,avail <pool>`,
// and changes only with the partitions, 370 GiB in create-tank.sh and 100 GiB in disko.nix. Add
// every new pool, because one with no entry raises no alert.
const poolBytes = { tank: 382_873_000_000, rpool: 103_516_000_000 };

const freeBytes = [
  buildDiskBytes('node_filesystem_avail_bytes'),

  // the datasets of a pool share its free space, and a quota can only show less of it
  `or max by (volume) (label_replace(node_filesystem_avail_bytes{${datasets}},`,
  '"volume", "ZFS pool $1", "device", "([^/]+).*"))',
].join(' ');

const sizeBytes = [
  buildDiskBytes('node_filesystem_size_bytes'),
  ...Object.entries(poolBytes).map(
    ([pool, bytes]) => `or label_replace(vector(${bytes}), "volume", "ZFS pool ${pool}", "", "")`,
  ),
].join(' ');

const twoDaysSeconds = 2 * 86_400;
const twoDaysOfFree = `(${freeBytes})[2d:1h]`;

// at one sample an hour
const samplesInDay = 24;

// The full share of each disk or pool that has under 10% free, or fills within 2 days at the rate of
// the last 2. Builds move tank's free space by tens of GB within hours, so over a shorter window, or
// a new series with under a day of samples, a dip reads as a trend.
export const volumeFillingQuery = [
  `(1 - (${freeBytes}) / (${sizeBytes}))`,
  `and ((${freeBytes}) / (${sizeBytes}) < 0.1`,
  `or (predict_linear(${twoDaysOfFree}, ${twoDaysSeconds}) < 0`,
  `and count_over_time(${twoDaysOfFree}) >= ${samplesInDay}))`,
].join(' ');

function buildDiskBytes(metric: string): string {
  return [
    'max by (volume) (label_replace(',
    `(${metric}{${disks}} unless node_filesystem_readonly{${disks}} == 1)`,
    `or ${metric}{${quotaDatasets}},`,
    '"volume", "$1", "mountpoint", "(.+)"))',
  ].join(' ');
}
