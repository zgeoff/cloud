# shellcheck shell=bash
# Makes the home server's two data pools: fast, a mirror on partition 3 of both NVMe drives, and
# bulk, on the whole hard drive. It runs once in the server's life: a reinstall keeps the partitions
# and the pools. create-pools.nix sets FAST_DISKS and BULK_DISK, and writeShellApplication adds the
# strict mode.
#
# It checks everything before it changes anything. It refuses when either pool is imported or can be
# imported, when a drive is missing, when it can't read the system's partitions on an NVMe drive or
# finds a partition 3 there, or when the hard drive shows a partition table, a filesystem or any
# byte but zero in its first 1 MiB. zpool create never runs with -f.
#
# When it stops partway, run it no more: it refuses the half it made. Look at `sgdisk --print` of
# each drive and `zpool list`, then make the missing partition or pool by hand, as the end of this
# script does.

refuse() {
  echo "create-pools: $1" >&2
  exit 1
}

# a filesystem, a pool member or a partition table; blkid's own partition entry tags are left out.
# Exit 2 is "nothing found". Any other failure, such as two signatures at once, refuses too
require_blank() {
  local device="$1" status=0 found
  found=$(blkid --probe --match-tag TYPE --match-tag PTTYPE --output export "$device") || status=$?
  if [ -n "$found" ] || { [ "$status" != 0 ] && [ "$status" != 2 ]; }; then
    refuse "$device already holds data: blkid exit $status ${found//$'\n'/ }"
  fi
}

# whether partition <number> is on <disk>. A table that sgdisk can't read refuses
has_partition() {
  local info
  info=$(sgdisk --info="$2" "$1") || refuse "sgdisk cannot read the partition table of $1"
  grep '^Partition GUID code:' <<< "$info" > /dev/null
}

# create-pools.nix sets both
# shellcheck disable=SC2153
read -r -a fast_disks <<< "$FAST_DISKS"
# shellcheck disable=SC2153
bulk_disk="$BULK_DISK"

# zpool import with no pool name only lists what it finds
importable=$(zpool import 2> /dev/null || true)
for pool in fast bulk; do
  if zpool list "$pool" > /dev/null 2>&1; then
    refuse "a pool named $pool is already imported"
  fi
  if grep -E "^ *pool: $pool\$" <<< "$importable" > /dev/null; then
    refuse "a pool named $pool is on these drives already; import it with 'zpool import $pool'"
  fi
done
for disk in "${fast_disks[@]}"; do
  [ -b "$disk" ] || refuse "$disk is not there"
  has_partition "$disk" 2 || refuse "$disk has no system partition: install the system first"
  ! has_partition "$disk" 3 || refuse "partition 3 already exists on $disk"
done
[ -b "$bulk_disk" ] || refuse "$bulk_disk is not there"
require_blank "$bulk_disk"
if ! cmp --silent --bytes=1048576 "$bulk_disk" /dev/zero; then
  refuse "$bulk_disk holds data that blkid does not know, or cannot be read"
fi

parts=()
labels=(fast-a fast-b)
for i in "${!fast_disks[@]}"; do
  # under the space left on a 1 TB drive, so a slightly smaller replacement still fits
  sgdisk --new=3:0:+820G --typecode=3:BF00 --change-name="3:${labels[i]}" "${fast_disks[i]}"
  partprobe "${fast_disks[i]}" || true
  parts+=("/dev/disk/by-partlabel/${labels[i]}")
done
udevadm trigger --subsystem-match=block
udevadm settle --timeout 120

for part in "${parts[@]}"; do
  [ -b "$part" ] || refuse "$part did not appear"
  require_blank "$part"
done

options=(-o ashift=12 -O mountpoint=none -O compression=lz4 -O atime=off -O xattr=sa)
zpool create "${options[@]}" fast mirror "${parts[@]}"
zpool create "${options[@]}" bulk "$bulk_disk"
echo "create-pools: created fast on ${parts[*]} and bulk on $bulk_disk"
