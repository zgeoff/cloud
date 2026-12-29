# shellcheck shell=bash
# The sending half of the nightly copy of the encrypted datasets to the home server
# (docs/runbooks/home-copy.md), run as root by home-copy-sender.service (home-copy-sender.nix).
# It fills the dataset cluster-volumes from a frozen view of k3s's volume, takes a snapshot of each
# dataset it sends, sends each one raw, so the receiver never holds a key, and keeps a bookmark of
# each copied snapshot as the base of the next incremental send. The volume itself is never sent. It
# touches no snapshot or bookmark outside its own home-copy- prefix.
#
# With the argument clear, it only removes the frozen view that an interrupted run left.
#
# Inputs: ENCRYPTION_ROOT, DATASETS and POOLS (space-separated), RECEIVER_ADDRESS, RECEIVER_PORT,
# KNOWN_HOSTS (the pinned host key under the name home-copy), SSH_KEY, TEXTFILE_DIR,
# DATABASE_COPY_COMMAND (empty for none), DATABASE_COPY_DIRECTORY, FILL_COMMAND
# (home-copy-fill.sh), VOLUMES_MOUNTPOINT, VOLUMES_QUOTA, MAX_SEND_GIB, QUERY_TIMEOUT,
# TRANSFER_TIMEOUT, DATABASE_TIMEOUT and FILL_TIMEOUT (durations of timeout(1)).
export LC_ALL=C

read -ra datasets <<< "${DATASETS:?}"
read -ra pools <<< "${POOLS:?}"

prefix=home-copy-
snapshot_pattern='^home-copy-[0-9]{8}T[0-9]{6}Z$'
kept_bookmarks=60
kept_database_copies=3
metrics=$TEXTFILE_DIR/home_copy.prom
# the dataset this script fills, and the zvol it fills it from
cluster_volumes=cluster-volumes
source_volume=rancher
frozen=$ENCRYPTION_ROOT/$source_volume@${prefix}frozen
clone=$ENCRYPTION_ROOT/${prefix}clone

# -F /dev/null: no host or user setting widens what the connection trusts or offers
ssh_command=(
  ssh -F /dev/null
  -o BatchMode=yes
  -o ConnectTimeout=30
  -o ServerAliveInterval=30
  -o ServerAliveCountMax=4
  -o StrictHostKeyChecking=yes
  -o "UserKnownHostsFile=$KNOWN_HOSTS"
  -o GlobalKnownHostsFile=/dev/null
  -o HostKeyAlias=home-copy
  -o UpdateHostKeys=no
  -o IdentitiesOnly=yes
  -o IdentityAgent=none
  -i "$SSH_KEY"
  -p "$RECEIVER_PORT"
  "root@$RECEIVER_ADDRESS"
)

failed=0
made_snapshot=""
database_success=""
declare -A dataset_success=()
declare -A pool_healthy=()

# the last success timestamps and pool readings of the earlier runs, which a failure leaves as they are
read_previous_metrics() {
  local name value dataset pool
  [ -f "$metrics" ] || return 0
  while read -r name value; do
    case $name in
      home_copy_database_last_success_timestamp_seconds) database_success=$value ;;
      'home_copy_last_success_timestamp_seconds{dataset="'*)
        dataset=${name#*'"'}
        dataset_success[${dataset%'"}'}]=$value
        ;;
      'home_pool_healthy{pool="'*)
        pool=${name#*'"'}
        pool_healthy[${pool%'"}'}]=$value
        ;;
    esac
  done < "$metrics"
}

# shellcheck disable=SC2329 # finish calls it, from the EXIT trap
write_metrics() {
  local temporary dataset pool
  mkdir -p "$TEXTFILE_DIR"
  temporary=$(mktemp -p "$TEXTFILE_DIR" .home_copy.XXXXXX)
  {
    echo "# HELP home_copy_last_success_timestamp_seconds When the dataset was last copied to the home server."
    echo "# TYPE home_copy_last_success_timestamp_seconds gauge"
    for dataset in "${datasets[@]}"; do
      if [ -n "${dataset_success[$dataset]:-}" ]; then
        echo "home_copy_last_success_timestamp_seconds{dataset=\"$dataset\"} ${dataset_success[$dataset]}"
      fi
    done
    echo "# HELP home_copy_database_last_success_timestamp_seconds When a fresh database copy was last made before a snapshot."
    echo "# TYPE home_copy_database_last_success_timestamp_seconds gauge"
    if [ -n "$database_success" ]; then
      echo "home_copy_database_last_success_timestamp_seconds $database_success"
    fi
    echo "# HELP home_pool_healthy 1 when the home server's pool was healthy when a run last asked, 0 when it was not or was missing."
    echo "# TYPE home_pool_healthy gauge"
    for pool in "${pools[@]}"; do
      # a pool that no run has read has no sample, because nothing is known of it
      if [ -n "${pool_healthy[$pool]:-}" ]; then
        echo "home_pool_healthy{pool=\"$pool\"} ${pool_healthy[$pool]}"
      fi
    done
    echo "# HELP home_copy_last_run_timestamp_seconds When the last run ended."
    echo "# TYPE home_copy_last_run_timestamp_seconds gauge"
    echo "home_copy_last_run_timestamp_seconds $(date +%s)"
  } > "$temporary"
  chmod 0644 "$temporary"
  mv "$temporary" "$metrics"
}

# shellcheck disable=SC2329 # the EXIT trap calls it
finish() {
  local status=$?
  clear_frozen_volume || status=1
  # the bookmarks stay; a snapshot would hold on to every block it names until the next run
  if [ -n "$made_snapshot" ]; then
    zfs destroy -r "$ENCRYPTION_ROOT@$made_snapshot" || {
      echo "home-copy: could not destroy $ENCRYPTION_ROOT@$made_snapshot; the next run tries again" >&2
      status=1
    }
  fi
  write_metrics
  exit "$status"
}

# zfs destroy, tried again while udev or a closing mount still holds the device
destroy_when_free() {
  local attempt
  for ((attempt = 1; attempt < 10; attempt++)); do
    ! zfs destroy "$@" 2> /dev/null || return 0
    sleep 1
  done
  zfs destroy "$@"
}

# the clone first: a snapshot with a clone cannot be destroyed
clear_frozen_volume() {
  local status=0
  if zfs list -H -o name "$clone" > /dev/null 2>&1; then
    destroy_when_free "$clone" || {
      echo "home-copy: could not destroy $clone; if it has a snapshot that no run made, destroy that snapshot, and the next run clears the clone" >&2
      status=1
    }
  fi
  if zfs list -H -o name -t snapshot "$frozen" > /dev/null 2>&1; then
    destroy_when_free "$frozen" || status=1
  fi
  return "$status"
}

# While the frozen snapshot is there, every block the cluster overwrites takes new space. Only the
# rest of the volume's reservation is sure to be there for it, because guests can fill the pool, and
# ext4 loses data on a pool with no space. So no snapshot is taken with under a third of the volume's
# size left. That is 47 GB of a 140 GiB volume, and the most the volume wrote in any 20 minutes, the
# fill's limit, was 37 GB in the two weeks to 28 December 2026.
check_volume_room() {
  local volume=$ENCRYPTION_ROOT/$source_volume listed size reserved used room
  listed=$(zfs list -Hp -o volsize,reservation,used "$volume") || return 1
  read -r size reserved used <<< "$listed"
  room=$((reserved > used ? reserved - used : 0))
  if ((room < size / 3)); then
    echo "home-copy: the reservation of $volume has $(numfmt --to=iec-i --suffix=B "$room") left for the cluster's writes during a copy, under a third of the volume, so no snapshot of it is taken; see docs/runbooks/home-copy.md#make-room-to-copy-the-cluster-volume" >&2
    return 1
  fi
}

# Makes the cluster-volumes dataset when it is missing, and brings it up to date from a clone of a
# snapshot of the live volume. The live volume is never mounted a second time.
fill_cluster_volumes() {
  local volumes=$ENCRYPTION_ROOT/$cluster_volumes encryption

  # before anything is written: the cluster's secrets must never land in the clear
  encryption=$(zfs get -H -o value encryption "$ENCRYPTION_ROOT") || return 1
  if [ "$encryption" = off ]; then
    echo "home-copy: $ENCRYPTION_ROOT is not encrypted, so nothing is copied into $volumes" >&2
    return 1
  fi
  if ! zfs list -H -o name "$volumes" > /dev/null 2>&1; then
    # compression stores each run of zeros as a hole, so rsync needs no --sparse
    zfs create -o canmount=noauto -o mountpoint="$VOLUMES_MOUNTPOINT" -o compression=lz4 \
      -o acltype=posix -o xattr=sa "$volumes" || return 1
  fi
  zfs set quota="$VOLUMES_QUOTA" "$volumes" || return 1

  check_volume_room || return 1
  zfs snapshot "$frozen" || return 1
  zfs clone -o refreservation=none "$frozen" "$clone" || return 1
  # udev links the clone's device a moment after the clone is made
  local waited
  for ((waited = 0; waited < 30; waited++)); do
    udevadm settle
    [ ! -e "/dev/zvol/$clone" ] || break
    sleep 1
  done

  # a mount namespace of its own: no mount the fill makes outlives it, however it ends
  timeout -s KILL "$FILL_TIMEOUT" unshare --mount --propagation private -- \
    "$FILL_COMMAND" "/dev/zvol/$clone" "$volumes" "$VOLUMES_MOUNTPOINT"
}

destroy_leftover_snapshots() {
  local names name status=0
  names=$(zfs list -H -o name -t snapshot -r "$ENCRYPTION_ROOT") || return 1
  while IFS= read -r name; do
    if [[ ${name#*@} == "$prefix"* ]]; then
      zfs destroy "$name" || status=1
    fi
  done <<< "$names"
  return "$status"
}

# keeps the newest copies under the label nightly that passed the command's integrity check, and
# removes what is older than them. A directory a failed copy left counts for none, and other labels,
# such as a host switch's, stay
remove_old_database_copies() {
  local directory index good=0 status=0
  local copies=()
  for directory in "$DATABASE_COPY_DIRECTORY"/nightly-*; do
    if [[ ${directory##*/} =~ ^nightly-[0-9]{8}T[0-9]{6}$ ]] && [ -d "$directory" ]; then
      copies+=("$directory")
    fi
  done
  # a glob expands in name order, so the newest timestamps come last
  for ((index = ${#copies[@]} - 1; index >= 0; index--)); do
    if ((good >= kept_database_copies)); then
      rm -rf -- "${copies[index]}" || status=1
    elif grep -qxF 'integrity ok' "${copies[index]}/COPY-INFO" 2> /dev/null; then
      good=$((good + 1))
    fi
  done
  return "$status"
}

# Every command checks its own status: errexit is off inside a function called before ||.
copy_dataset() {
  local name=$1 encryption type newest estimate key value size=""
  local dataset=$ENCRYPTION_ROOT/$1
  local send_options=(-w)

  encryption=$(zfs get -H -o value encryption "$dataset") || return 1
  if [ "$encryption" = off ]; then
    echo "home-copy: $dataset is not encrypted, so it is not sent" >&2
    return 1
  fi

  # again here, because the first check passes a dataset whose type it can't read
  type=$(zfs get -H -o value type "$dataset") || return 1
  if [ "$type" != filesystem ]; then
    echo "home-copy: $dataset is a $type, so it is not sent" >&2
    return 1
  fi

  newest=$(timeout -s KILL "$QUERY_TIMEOUT" "${ssh_command[@]}" "newest $name") || {
    echo "home-copy: could not ask the receiver for the newest copy of $dataset, so nothing is sent" >&2
    return 1
  }

  if [ "$newest" != none ]; then
    if [[ ! $newest =~ $snapshot_pattern ]]; then
      echo "home-copy: the receiver named no snapshot of $dataset that this run can read, so nothing is sent" >&2
      return 1
    fi
    if ! zfs list -H -o name -t bookmark "$dataset#$newest" > /dev/null; then
      echo "home-copy: $dataset has no bookmark for the receiver's newest copy, $newest; set the old copy aside as docs/runbooks/home-copy.md#set-an-incompatible-copy-aside says" >&2
      return 1
    fi
    send_options+=(-i "#$newest")
  fi

  # a surprise, such as a volume that grew, must not fill the home connection for days
  estimate=$(zfs send -nP "${send_options[@]}" "$dataset@$made_snapshot") || return 1
  while read -r key value _; do
    [ "$key" != size ] || size=$value
  done <<< "$estimate"
  if [[ ! $size =~ ^[0-9]+$ ]]; then
    echo "home-copy: zfs gave no size for the send of $dataset, so nothing is sent" >&2
    return 1
  fi
  if ((size > MAX_SEND_GIB * 1024 * 1024 * 1024)); then
    echo "home-copy: the send of $dataset is about $(numfmt --to=iec-i --suffix=B "$size"), over the limit of ${MAX_SEND_GIB}GiB, so nothing is sent; see docs/runbooks/home-copy.md#send-more-than-the-limit" >&2
    return 1
  fi

  # KILL at the deadline: a TERM with a grace period lets a command run past its limit
  timeout -s KILL "$TRANSFER_TIMEOUT" zfs send "${send_options[@]}" "$dataset@$made_snapshot" |
    timeout -s KILL "$TRANSFER_TIMEOUT" "${ssh_command[@]}" "receive $name $made_snapshot" || {
    echo "home-copy: the copy of $dataset failed" >&2
    return 1
  }
  echo "home-copy: copied $dataset@$made_snapshot"
}

query_pools() {
  local answer pool status=0
  answer=$(timeout -s KILL "$QUERY_TIMEOUT" "${ssh_command[@]}" pools) || {
    echo "home-copy: could not ask the receiver about its pools" >&2
    return 1
  }
  for pool in "${pools[@]}"; do
    if grep -qxF "$pool healthy" <<< "$answer"; then
      pool_healthy[$pool]=1
    elif grep -qxF "$pool unhealthy" <<< "$answer"; then
      pool_healthy[$pool]=0
    else
      echo "home-copy: the receiver's answer leaves out its pool $pool" >&2
      status=1
    fi
  done
  return "$status"
}

remove_old_bookmarks() {
  local dataset=$ENCRYPTION_ROOT/$1 listed index status=0
  local bookmarks=()
  listed=$(zfs list -H -o name -t bookmark -s createtxg -d 1 "$dataset") || return 1
  mapfile -t bookmarks < <(grep -F "#$prefix" <<< "$listed")
  for ((index = 0; index < ${#bookmarks[@]} - kept_bookmarks; index++)); do
    zfs destroy "${bookmarks[index]}" || status=1
  done
  return "$status"
}

if [ "${1-}" = clear ]; then
  clear_frozen_volume
  exit
fi

read_previous_metrics
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

clear_frozen_volume || failed=1
destroy_leftover_snapshots || failed=1

if [ -n "$DATABASE_COPY_COMMAND" ]; then
  if timeout -k 60 "$DATABASE_TIMEOUT" "$DATABASE_COPY_COMMAND"; then
    database_success=$(date +%s)
    remove_old_database_copies || failed=1
  else
    echo "home-copy: the database copy failed; the datasets are copied without a fresh one" >&2
    failed=1
  fi
fi

# a half-filled cluster-volumes is never sent
wanted=()
for name in "${datasets[@]}"; do
  # a volume is never sent, k3s's least of all: the copies are of files
  # quiet: cluster-volumes does not exist before the first fill
  if [ "$(zfs get -H -o value type "$ENCRYPTION_ROOT/$name" 2> /dev/null)" = volume ]; then
    echo "home-copy: $ENCRYPTION_ROOT/$name is a volume, so it is not sent" >&2
    failed=1
    continue
  fi
  if [ "$name" = "$cluster_volumes" ]; then
    filled=0
    fill_cluster_volumes || filled=1
    clear_frozen_volume || failed=1
    if ((filled != 0)); then
      echo "home-copy: could not fill $ENCRYPTION_ROOT/$name, so it is not sent" >&2
      failed=1
      continue
    fi
  fi
  wanted+=("$name")
done

snapshot=$prefix$(date -u +%Y%m%dT%H%M%SZ)

# each dataset on its own, so one that takes no snapshot stops no other. Bookmarks before any send, so
# every copy the receiver gets has its base here, however the run ends. A dataset with no bookmark is
# not sent: its copy could never be followed by another.
bookmarked=()
for name in "${wanted[@]}"; do
  if ! zfs snapshot "$ENCRYPTION_ROOT/$name@$snapshot"; then
    failed=1
    continue
  fi
  made_snapshot=$snapshot
  if zfs bookmark "$ENCRYPTION_ROOT/$name@$snapshot" "$ENCRYPTION_ROOT/$name#$snapshot"; then
    bookmarked+=("$name")
  else
    failed=1
  fi
done

for name in "${bookmarked[@]}"; do
  if copy_dataset "$name"; then
    dataset_success[$name]=$(date +%s)
  else
    failed=1
  fi
done

query_pools || failed=1

for name in "${bookmarked[@]}"; do
  remove_old_bookmarks "$name" || failed=1
done

exit "$failed"
