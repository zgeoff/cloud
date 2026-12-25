# shellcheck shell=bash
# Fills the cluster-volumes dataset from a clone of a snapshot of k3s's volume, for
# home-copy-sender.sh, which makes and destroys the clone and runs this in a mount namespace of its
# own. It copies k3s/server and k3s/storage, less the excluded volumes, and rewrites only what
# changed, so the next incremental send stays small.
#
# Arguments: the clone's device, the dataset to fill and that dataset's mountpoint.
# Input: EXCLUDED_VOLUMES, space-separated shell patterns on the name of a folder of k3s/storage.
export LC_ALL=C

device=${1:?}
dataset=${2:?}
mountpoint=${3:?}
read -ra patterns <<< "${EXCLUDED_VOLUMES-}"

source_mount=$(mktemp -d)
# shellcheck disable=SC2329 # the EXIT trap calls it
unmount_all() {
  umount "$mountpoint" 2> /dev/null || true
  umount "$source_mount" 2> /dev/null || true
  rmdir "$source_mount" || true
}
trap unmount_all EXIT

# read-write, so ext4 replays its journal into the clone
mount -t ext4 -o nosuid,nodev,noexec "$device" "$source_mount"
zfs mount "$dataset"
# without the mount, the copy would land on the root disk in the clear
if [ "$(findmnt -rn -o SOURCE --mountpoint "$mountpoint")" != "$dataset" ]; then
  echo "home-copy: $dataset is not mounted at $mountpoint" >&2
  exit 1
fi

# each excluded folder by its own name; a pattern that matches none would hide a renamed volume
excluded=()
for pattern in "${patterns[@]}"; do
  matched=0
  for folder in "$source_mount"/k3s/storage/*/; do
    name=${folder%/}
    name=${name##*/}
    # shellcheck disable=SC2053 # unquoted, so the pattern matches as one
    if [[ $name == $pattern ]]; then
      excluded+=("--exclude=/storage/$name/")
      matched=1
    fi
  done
  if ((matched == 0)); then
    echo "home-copy: the excluded volume pattern $pattern matches no volume" >&2
    exit 1
  fi
done

# --inplace writes through every hard link of a file, so names that the copy still holds as one file
# and the volume no longer does are unlinked first, for rsync to make again
linked=$(mktemp)
exec 3> "$linked"
exec 4< "$linked"
# the names leave no file behind, however this ends
rm -- "$linked"
(cd "$mountpoint" && find . -type f -links +1 -printf '%i\0%p\0') >&3
declare -A source_of=()
while IFS= read -r -d '' inode && IFS= read -r -d '' path; do
  # a name that is gone from the volume is written by nothing
  source_inode=$(stat -c %i -- "$source_mount/k3s/$path" 2> /dev/null) || continue
  [ "${source_of[$inode]:=$source_inode}" = "$source_inode" ] || rm -- "$mountpoint/$path"
done <&4
exec 3>&- 4<&-

# --delete-excluded: a volume excluded after it was copied leaves the copy too. --checksum: a file
# rewritten at the same size with its old modification time still differs. --modify-window=-1: times
# are compared to the nanosecond, a folder's too
rsync --archive --hard-links --acls --xattrs --numeric-ids --inplace --no-whole-file \
  --delete --delete-excluded --checksum --modify-window=-1 "${excluded[@]}" \
  "$source_mount/k3s/server" "$source_mount/k3s/storage" "$mountpoint/"
