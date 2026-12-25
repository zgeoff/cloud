# shellcheck shell=bash
# The receiving half of the nightly copy to the home server (docs/runbooks/home-copy.md): the
# forced command of the sender's key (home-copy-receiver.nix). It takes exactly these commands from
# SSH_ORIGINAL_COMMAND, matched as text and never evaluated, and refuses anything else:
#   newest <dataset>                    the newest copy's snapshot name, or none when there is no copy
#   receive <dataset> <snapshot name>   a raw send stream on stdin
#   pools                               each configured pool, healthy or unhealthy
# The copies stay encrypted: nothing here loads a key or mounts anything.
#
# Inputs: PARENT, DATASETS and POOLS (space-separated), QUOTA, KEEP_DAYS and KEEP_COUNT.
export LC_ALL=C

read -ra datasets <<< "${DATASETS:?}"
read -ra pools <<< "${POOLS:?}"

request=${SSH_ORIGINAL_COMMAND:-}
snapshot_pattern='home-copy-[0-9]{8}T[0-9]{6}Z'

refuse() {
  echo "home-copy-receiver: refused; this key runs only newest <dataset>, receive <dataset> <snapshot name> and pools" >&2
  exit 2
}

require_dataset() {
  local dataset
  for dataset in "${datasets[@]}"; do
    [ "$dataset" != "$1" ] || return 0
  done
  refuse
}

print_newest() {
  local target=$PARENT/$1 listed newest
  # the whole pool's listing succeeds, or the run fails: only a listing without the dataset says
  # that there is no copy
  listed=$(zfs list -H -o name -t filesystem,volume -r "${PARENT%%/*}")
  if ! grep -qxF "$target" <<< "$listed"; then
    echo none
    return
  fi
  listed=$(zfs list -H -o name -t snapshot -s createtxg -d 1 "$target")
  newest=$(sed -nE "s/^.*@($snapshot_pattern)\$/\1/p" <<< "$listed" | tail -n 1)
  if [ -z "$newest" ]; then
    echo "home-copy-receiver: $target exists with no home-copy-* snapshot" >&2
    exit 1
  fi
  echo "$newest"
}

# destroys a copy's snapshot only when it is both over KEEP_DAYS old, by the time the sender took
# it, and not among the newest KEEP_COUNT
remove_old_snapshots() {
  local target=$1 listed cutoff index snapshot creation
  local snapshots=()
  cutoff=$(($(date +%s) - KEEP_DAYS * 86400))
  listed=$(zfs list -H -p -o name,creation -t snapshot -s createtxg -d 1 "$target")
  mapfile -t snapshots < <(grep -E "@$snapshot_pattern"$'\t' <<< "$listed")
  for ((index = 0; index < ${#snapshots[@]} - KEEP_COUNT; index++)); do
    IFS=$'\t' read -r snapshot creation <<< "${snapshots[index]}"
    if ((creation < cutoff)); then
      # the copy is in; a snapshot that stays, such as a held one, only takes space
      zfs destroy "$snapshot" || echo "home-copy-receiver: could not destroy $snapshot" >&2
    fi
  done
}

receive() {
  local target=$PARENT/$1
  if ! zfs list -H -o name "$PARENT" > /dev/null 2>&1; then
    zfs create -p -o mountpoint=none -o canmount=off -o volmode=none -o quota="$QUOTA" "$PARENT"
  fi
  # the sender sends filesystems alone, but a compromised one could send a volume under an allowed
  # name: volmode=none gives it no device on this host, whose kernel would read its partitions
  zfs set quota="$QUOTA" volmode=none "$PARENT"
  # no -F: a receive never rolls back or replaces what is there. A stream can carry properties, so
  # none that mounts the copy, makes a volume device or reserves space is taken from it
  zfs receive -u -o volmode=none -x mountpoint -x reservation -x refreservation "$target@$2"
  remove_old_snapshots "$target"
}

print_pools() {
  local pool
  for pool in "${pools[@]}"; do
    # -x counts read, write and checksum errors, not only a missing drive
    if [ "$(zpool status -x "$pool" 2> /dev/null)" = "pool '$pool' is healthy" ]; then
      echo "$pool healthy"
    else
      echo "$pool unhealthy"
    fi
  done
}

if [ "$request" = pools ]; then
  print_pools
elif [[ $request =~ ^newest\ ([A-Za-z0-9_-]+)$ ]]; then
  require_dataset "${BASH_REMATCH[1]}"
  print_newest "${BASH_REMATCH[1]}"
elif [[ $request =~ ^receive\ ([A-Za-z0-9_-]+)\ ($snapshot_pattern)$ ]]; then
  name=${BASH_REMATCH[1]}
  snapshot=${BASH_REMATCH[2]}
  require_dataset "$name"
  receive "$name" "$snapshot"
else
  refuse
fi
