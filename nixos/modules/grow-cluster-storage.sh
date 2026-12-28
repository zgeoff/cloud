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

read -r size reserved refreserved used block copies < <(
  zfs list -Hp -o volsize,reservation,refreservation,used,volblocksize,copies "$volume"
)
check_device "$size"
filesystem=$(filesystem_bytes)
((filesystem <= size)) || refuse "filesystem exceeds the device"

target=$((MINIMUM_GIB * gib))
if ((size > target)); then target=$size; fi

# Ask ZFS for the space a full volume needs, including metadata, without creating a volume.
required=$(zfs create -nP -V "$target" -b "$block" -o "copies=$copies" "$volume-size-probe" |
  awk '$1 == "property" && $2 == "refreservation" { print $3 }')
[[ "$required" =~ ^[0-9]+$ ]] || refuse "invalid reservation preview"
((required >= target)) || refuse "reservation preview is smaller than the volume"

if ((size == target && reserved >= required && refreserved == 0 && filesystem == size)); then
  echo "$volume already meets the minimum of $MINIMUM_GIB GiB"
  exit 0
fi

[[ $(zpool list -Ho health tank) == ONLINE ]] || refuse "tank is not online"
# The volume's used space includes what a refreservation holds.
held=$((used > reserved ? used : reserved))
extra=$((required > held ? required - held : 0))
# A change of the reservation's kind alone takes no space from guests, so it needs no check.
growing=$((extra > 0 || filesystem < target))
if ((growing)); then check_capacity "$extra"; fi

# A reservation counts the volume's snapshots, so the nightly copy can take one however little space
# the pool has free. A refreservation leaves them out, and ZFS then refuses a snapshot unless the
# pool can hold the volume's data a second time. The reservation comes first, so the cluster's
# space is held throughout, and before the size, so a larger volume never outgrows it.
if ((reserved < required)); then zfs set "reservation=$required" "$volume"; fi
if ((refreserved > 0)); then zfs set refreservation=none "$volume"; fi

if ((size < target)); then
  # Refuse if the device changed during the capacity check.
  check_device "$size"
  zfs set "volsize=$target" "$volume"
fi

read -r size reserved refreserved < <(zfs list -Hp -o volsize,reservation,refreservation "$volume")
((size == target && reserved >= required && refreserved == 0)) || refuse "unexpected volume size or reservation"
if ((growing)); then check_capacity 0; fi
check_device "$target"
if ((filesystem < target)); then
  resize2fs "$device"
  [[ $(filesystem_bytes) == "$target" ]] || refuse "filesystem did not reach $target bytes"
fi
echo "$volume and its filesystem now hold $target bytes"
