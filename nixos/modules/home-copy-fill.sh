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

# --delete-excluded: a volume excluded after it was copied leaves the copy too. --modify-window=-1:
# a file rewritten in the same second at the same size still differs
rsync --archive --hard-links --acls --xattrs --numeric-ids --inplace --no-whole-file \
  --delete --delete-excluded --modify-window=-1 "${excluded[@]}" \
  "$source_mount/k3s/server" "$source_mount/k3s/storage" "$mountpoint/"
