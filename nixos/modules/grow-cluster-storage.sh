# shellcheck shell=bash
set -euo pipefail
export LC_ALL=C
volume=tank/cloud/rancher
device=/dev/zvol/$volume
gib=$((1024 * 1024 * 1024))

refuse() {
  echo "Cannot grow $volume: $*" >&2
  exit 1
}

check_device() {
  local source mounted filesystem_type options
  source=$(readlink -e "$device")
  read -r mounted filesystem_type options < <(findmnt -rn -o SOURCE,FSTYPE,VFS-OPTIONS --mountpoint /var/lib/rancher)
  [[ "$mounted $filesystem_type" == "$source ext4" ]] || refuse "expected $source ext4, found $mounted $filesystem_type"
  [[ ",$options," == *,rw,* ]] || refuse "the filesystem is not mounted read-write"
  [[ $(blockdev --getsize64 "$device") == "$1" ]] || refuse "device size differs from ZFS"
}

filesystem_bytes() {
  dumpe2fs -h "$device" | awk '
    /^Block count:/ { count = $3 }
    /^Block size:/ { size = $3 }
    END { if (!count || !size) exit 1; printf "%.0f\n", count * size }
  '
}

# Leave room for a 20 GiB builder above impd's reserve now and when image eviction starts.
check_capacity() {
  local used free capacity reserve threshold
  read -r used free < <(zfs list -Hp -o used,avail tank/imp)
  [[ "$used" =~ ^[0-9]+$ && "$free" =~ ^[0-9]+$ ]] || refuse "invalid guest capacity"
  [[ "$EVICT_HIGH" =~ ^[1-9][0-9]?$ ]] || refuse "invalid image eviction threshold"
  free=$((free - $1))
  capacity=$((used + free))
  reserve=$(((capacity + 19) / 20))
  if ((reserve < 5 * gib)); then reserve=$((5 * gib)); fi
  threshold=$((capacity * (100 - EVICT_HIGH) / 100))
  ((free >= reserve + 20 * gib)) || refuse "too little guest space for a builder"
  ((threshold >= reserve + 20 * gib)) || refuse "image eviction starts too late for a builder"
}

read -r size reserved block copies < <(zfs list -Hp -o volsize,refreservation,volblocksize,copies "$volume")
check_device "$size"
filesystem=$(filesystem_bytes)
((filesystem <= size)) || refuse "filesystem exceeds the device"

target=$((MINIMUM_GIB * gib))
if ((size > target)); then target=$size; fi

# Ask ZFS for the full reservation, including metadata, without creating a volume.
required=$(zfs create -nP -V "$target" -b "$block" -o "copies=$copies" "$volume-size-probe" |
  awk '$1 == "property" && $2 == "refreservation" { print $3 }')
[[ "$required" =~ ^[0-9]+$ ]] || refuse "invalid reservation preview"
((required >= target)) || refuse "reservation preview is smaller than the volume"

if ((size == target && reserved >= required && filesystem == size)); then
  echo "$volume already meets the minimum of $MINIMUM_GIB GiB"
  exit 0
fi

[[ $(zpool list -Ho health tank) == ONLINE ]] || refuse "tank is not online"
extra=$((required - reserved))
if ((extra < 0)); then extra=0; fi
check_capacity "$extra"

if ((size < target)); then
  # Refuse if the device changed during the capacity check.
  check_device "$size"
  zfs set "volsize=$target" "$volume"
fi

# A previous switch may have stopped between the volume, reservation and filesystem changes.
reserved=$(zfs get -Hp -o value refreservation "$volume")
if ((reserved < required)); then
  zfs set refreservation=auto "$volume"
fi
read -r size reserved < <(zfs list -Hp -o volsize,refreservation "$volume")
((size == target && reserved >= required)) || refuse "unexpected volume size or reservation"
check_capacity 0
check_device "$target"
if ((filesystem < target)); then
  resize2fs "$device"
  [[ $(filesystem_bytes) == "$target" ]] || refuse "filesystem did not reach $target bytes"
fi
echo "$volume and its filesystem now hold $target bytes"
