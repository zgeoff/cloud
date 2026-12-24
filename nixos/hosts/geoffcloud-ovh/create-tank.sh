# shellcheck shell=bash
# Makes partition 3 on both of the OVH server's drives, and the mirrored pool tank on them. It runs
# once in the server's life: a reinstall keeps the partitions and the pool (docs/runbooks/ovh-server.md).
# create-tank.nix sets DISKS to the two drives, and writeShellApplication adds the strict mode.
#
# It refuses, and changes nothing, when a pool named tank is imported or can be imported, or when
# either drive is missing or already has a partition 3. It also refuses to create the pool where a
# new partition already holds data, such as after partition 3's table entry was lost. zpool create
# never runs with -f.

refuse() {
  echo "create-tank: $1" >&2
  exit 1
}

# create-tank.nix sets DISKS
# shellcheck disable=SC2153
read -r -a disks <<< "$DISKS"

if zpool list tank > /dev/null 2>&1; then
  refuse "a pool named tank is already imported"
fi
# zpool import with no pool name only lists what it finds
if zpool import 2> /dev/null | grep -E '^ *pool: tank$' > /dev/null; then
  refuse "a pool named tank is on these drives already; import it with 'zpool import tank'"
fi
for disk in "${disks[@]}"; do
  [ -b "$disk" ] || refuse "$disk is not there"
  if sgdisk --info=3 "$disk" | grep '^Partition GUID code:' > /dev/null; then
    refuse "partition 3 already exists on $disk"
  fi
done

parts=()
labels=(tank-a tank-b)
for i in "${!disks[@]}"; do
  sgdisk --new=3:0:+370G --typecode=3:BF00 --change-name="3:${labels[i]}" "${disks[i]}"
  partprobe "${disks[i]}" || true
  parts+=("/dev/disk/by-partlabel/${labels[i]}")
done
udevadm trigger --subsystem-match=block
udevadm settle --timeout 120

for part in "${parts[@]}"; do
  [ -b "$part" ] || refuse "$part did not appear"
  # a filesystem, a pool member or a nested table; blkid's own partition entry tags are left out.
  # Exit 2 is "nothing found". Any other failure, such as two signatures at once, refuses too
  status=0
  found=$(blkid --probe --match-tag TYPE --match-tag PTTYPE --output export "$part") || status=$?
  if [ -n "$found" ] || { [ "$status" != 0 ] && [ "$status" != 2 ]; }; then
    refuse "$part already holds data, so no pool was created: blkid exit $status ${found//$'\n'/ }"
  fi
done

# the properties of the live host's pool, with no compatibility limit, as it has none
zpool create -o ashift=12 -O mountpoint=none -O compression=lz4 -O atime=off -O xattr=sa \
  tank mirror "${parts[@]}"
echo "create-tank: created tank on ${parts[*]}"
