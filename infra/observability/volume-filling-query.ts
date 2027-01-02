// /etc/rancher is a directory of the disk at /var/lib/rancher, and tmpfs is memory.
const disks = 'job="node-exporter", fstype!~"zfs|tmpfs|ramfs", mountpoint!="/etc/rancher"';

// A dataset with a quota can fill while its pool has room, so each one counts as a disk of its own.
// Add every dataset that gets a quota and is mounted on the host.
const quotaDatasets = 'tank/git-mirror';
const quotas = `job="node-exporter", device=~"${quotaDatasets}"`;
const datasets = `job="node-exporter", host!="geoffcloud-home", fstype="zfs", device!~"${quotaDatasets}"`;

// node-exporter reports no size for a pool. Each figure adds up `zfs list -Hp -o used,avail <pool>`,
// and changes only with the partitions, 370 GiB in create-tank.sh and 100 GiB in disko.nix. Add
// every new pool, because one with no entry raises no alert.
const poolBytes = { tank: 382_873_000_000, rpool: 103_516_000_000 };

const freeBytes = [
  buildDiskBytes('node_filesystem_avail_bytes'),
  'or max by (host, volume) (home_pool_avail_bytes)',
  `or max by (host, volume) (label_replace(node_filesystem_avail_bytes{${datasets}},`,
  '"volume", "ZFS pool $1", "device", "([^/]+).*"))',
].join(' ');

const sizeBytes = [
  buildDiskBytes('node_filesystem_size_bytes'),
  'or max by (host, volume) (home_pool_size_bytes)',
  ...Object.entries(poolBytes).map(
    ([pool, bytes]) => `or label_replace(vector(${bytes}), "volume", "ZFS pool ${pool}", "", "")`,
  ),
].join(' ');

const twoDaysSeconds = 2 * 86_400;

// Builds move tank's free space by tens of GB within hours, which reads as a trend over 12 hours
// alone, or in a series younger than 2 days. One step, such as a volume that takes space from its
// pool, reads as a trend over 2 days alone, for up to a day after it.
export const volumeFillingQuery = [
  `(1 - (${freeBytes}) / (${sizeBytes}))`,
  `and ((${freeBytes}) / (${sizeBytes}) < 0.1`,
  `or (predict_linear((${freeBytes})[2d:1h], ${twoDaysSeconds}) < 0`,
  `and predict_linear((${freeBytes})[12h:1h], ${twoDaysSeconds}) < 0`,
  `and count_over_time((${freeBytes})[2h:1h] offset 46h) > 0))`,
].join(' ');

// A dataset whose free space matches its pool's is short of pool space, not of quota, and the pool's
// own alert covers that.
function buildDiskBytes(metric: string): string {
  return [
    'max by (host, volume) (label_replace((',
    `${metric}{${disks}} or (${metric}{${quotas}} unless node_filesystem_avail_bytes{${quotas}}`,
    `>= scalar(max(node_filesystem_avail_bytes{${datasets}, device=~"tank/.+"}))))`,
    'unless node_filesystem_readonly{job="node-exporter"} == 1,',
    '"volume", "$1", "mountpoint", "(.+)"))',
  ].join(' ');
}
