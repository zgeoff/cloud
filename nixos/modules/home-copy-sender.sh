# shellcheck shell=bash
# The sending half of the nightly copy of the encrypted datasets to the home server
# (docs/runbooks/home-copy.md), run as root by home-copy-sender.service (home-copy-sender.nix).
# It takes one snapshot of the encryption root and its children, sends each dataset raw, so the
# receiver never holds a key, and keeps a bookmark of each copied snapshot as the base of the next
# incremental send. It touches no snapshot or bookmark outside its own home-copy- prefix.
#
# Inputs: ENCRYPTION_ROOT, DATASETS and POOLS (space-separated), RECEIVER_ADDRESS, RECEIVER_PORT,
# KNOWN_HOSTS (the pinned host key under the name home-copy), SSH_KEY, TEXTFILE_DIR,
# DATABASE_COPY_COMMAND (empty for none), DATABASE_COPY_DIRECTORY, QUERY_TIMEOUT, TRANSFER_TIMEOUT
# and DATABASE_TIMEOUT (durations of timeout(1)).
export LC_ALL=C

read -ra datasets <<< "${DATASETS:?}"
read -ra pools <<< "${POOLS:?}"

prefix=home-copy-
snapshot_pattern='^home-copy-[0-9]{8}T[0-9]{6}Z$'
kept_bookmarks=60
kept_database_copies=3
metrics=$TEXTFILE_DIR/home_copy.prom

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

# the last success timestamps of the earlier runs, which a failure leaves as they are
read_previous_metrics() {
  local name value dataset
  [ -f "$metrics" ] || return 0
  while read -r name value; do
    case $name in
      home_copy_database_last_success_timestamp_seconds) database_success=$value ;;
      'home_copy_last_success_timestamp_seconds{dataset="'*)
        dataset=${name#*'"'}
        dataset_success[${dataset%'"}'}]=$value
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
    echo "# HELP home_pool_healthy 1 when the home server's pool was healthy at the last run, 0 when it was not, was missing or could not be asked."
    echo "# TYPE home_pool_healthy gauge"
    for pool in "${pools[@]}"; do
      echo "home_pool_healthy{pool=\"$pool\"} ${pool_healthy[$pool]:-0}"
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
  local name=$1 encryption newest
  local dataset=$ENCRYPTION_ROOT/$1
  local send=(zfs send -w)

  encryption=$(zfs get -H -o value encryption "$dataset") || return 1
  if [ "$encryption" = off ]; then
    echo "home-copy: $dataset is not encrypted, so it is not sent" >&2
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
    send+=(-i "#$newest")
  fi

  # KILL at the deadline: a TERM with a grace period lets a command run past its limit
  timeout -s KILL "$TRANSFER_TIMEOUT" "${send[@]}" "$dataset@$made_snapshot" |
    timeout -s KILL "$TRANSFER_TIMEOUT" "${ssh_command[@]}" "receive $name $made_snapshot" || {
    echo "home-copy: the copy of $dataset failed" >&2
    return 1
  }
  echo "home-copy: copied $dataset@$made_snapshot"
}

query_pools() {
  local answer pool
  answer=$(timeout -s KILL "$QUERY_TIMEOUT" "${ssh_command[@]}" pools) || {
    echo "home-copy: could not ask the receiver about its pools" >&2
    return 1
  }
  for pool in "${pools[@]}"; do
    if grep -qxF "$pool healthy" <<< "$answer"; then
      pool_healthy[$pool]=1
    fi
  done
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

read_previous_metrics
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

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

snapshot=$prefix$(date -u +%Y%m%dT%H%M%SZ)
zfs snapshot -r "$ENCRYPTION_ROOT@$snapshot"
made_snapshot=$snapshot

# bookmarks first, so every copy the receiver gets has its base here, however the run ends. A
# dataset with no bookmark is not sent: its copy could never be followed by another.
bookmarked=()
for name in "${datasets[@]}"; do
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
