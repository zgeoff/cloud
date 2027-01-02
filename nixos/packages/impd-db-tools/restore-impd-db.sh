# shellcheck shell=bash
# Put a copy of impd's database back on geoffcloud (#9), packaged as restore-impd-db on the
# host's PATH (default.nix beside it). Runs ON THE HOST, as root, after imp-host is stopped
# (docs/runbooks/restore-geoff-cloud.md, section 2):
#
#   restore-impd-db /root/imp-db-backups/<copy> <generation>
#
# <generation> is the NixOS generation whose imp-host image matches the copy's COPY-INFO, and
# whose imp-host runs under Podman, as imp 6.0.0 and later run it. The order pairs them safely: restore the database while impd is stopped, then activate that
# generation, then start imp-host and check it runs the copy's image. A runtime mask cannot
# hold impd down through a switch on NixOS (the units in /etc outrank /run), so nothing here
# relies on one.
#
#   restore-impd-db --roll-back /root/imp-db-backups/<copy> <system>
#
# is the part of a failed switch's rollback that goes before the switch back to <system>, the store
# path of the system the host ran before (scripts/host/activate-system.sh). It stops imp-host. When
# the failed system's impd migrated the database, it puts the copy back, and it activates and
# starts nothing, because the switch back does. When the database has the copy's migrations, it
# leaves it as it is.
#
# An imp that was asleep at the copy can have run since, and its old memory over its newer disk
# would corrupt the disk. impd takes the 'sleep' tag off a memory before a guest runs from it or
# boots without it, so a memory that the replaced database still tags was never used. The script
# marks every other one as used in the database it puts back, the way impd does, and impd then
# boots those imps from their disks. A disk that grew since is no match for the memory either. When
# it cannot read the replaced database's memories, it says so and marks them all.
#
# impd finishes an operation that its database holds open before it looks at any of that, so a wake
# that the copy caught halfway would run again from its memory. The operation has ended or been cut
# since, so the script marks each open one as failed.
#
# It fails closed: every check runs before anything changes, and on any error
# it starts nothing and switches nothing. It preserves the stopped database and its WAL files
# in /root/imp-db-backups/pre-restore-<UTC time>/, stages the copy beside the database,
# checks it there, publishes it with one rename, and moves on only after a clean unmount.
# A copy needs COPY-INFO from scripts/copy-impd-db.sh. SQLITE3, SYSTEMCTL, CMP and
# IMPD_START_SLEEP name the sqlite3, systemctl, cmp and sleep it runs (default: those on PATH,
# where the package puts the pinned sqlite3 first), so the rehearsals in
# nixos/checks/impd-restore*.nix can put a stand-in in place of one.

roll_back=
if [ "${1:-}" = --roll-back ]; then
  roll_back=1
  shift
fi
copy="${1:?usage: restore-impd-db /root/imp-db-backups/<copy> <generation>}"
generation="${2:?usage: restore-impd-db /root/imp-db-backups/<copy> <generation>}"
profiles="${NIX_PROFILES_DIR:-/nix/var/nix/profiles}"
dataset="${IMPD_DATASET:-tank/imp}"
backups="${IMPD_BACKUPS:-/root/imp-db-backups}"
sqlite="${SQLITE3:-sqlite3}"
systemctl="${SYSTEMCTL:-systemctl}"
cmp="${CMP:-cmp}"
start_wait="${IMPD_START_WAIT_SECONDS:-60}"
start_sleep="${IMPD_START_SLEEP:-sleep}"
units=(imp-host)

# what has happened so far, for the error message
state="nothing was changed"

# set once the switch or start may have started impd: a failure then stops it again
starting=false

fail() {
  echo "restore-impd-db: $*" >&2
  stop_after_failure
  echo "restore-impd-db: $state" >&2
  exit 1
}

stop_after_failure() {
  if [ "$starting" = true ]; then
    if "$systemctl" stop "${units[@]}"; then
      state="$state; imp-host is stopped again"
    else
      state="$state; stopping imp-host FAILED, check it by hand"
    fi
  fi
}

trap 'fail "failed at line $LINENO"' ERR

step() {
  printf '== %s\n' "$*"
}

# image_by_digest <ref>: prints <ref> without the tag before its digest. Podman names an image
# pulled by tag and digest as <name>@sha256:<digest>, while the unit and an older COPY-INFO name it
# <name>:<tag>@sha256:<digest>; the digest alone names the image.
image_by_digest() {
  sed -E 's|^(.*/[^/:@]+):[^/@]+@|\1@|' <<< "$1"
}

step "check the copy"
[ -f "$copy/imp.sqlite" ] || fail "$copy/imp.sqlite is missing"
[ -f "$copy/COPY-INFO" ] || fail "$copy/COPY-INFO is missing; only a copy-impd-db.sh copy is restorable"
[ "$("$sqlite" "$copy/imp.sqlite" 'PRAGMA integrity_check;')" = ok ] || fail "the copy fails integrity_check"
copy_image="$(sed -n 's/^image //p' "$copy/COPY-INFO")"
# lastMigration, as `impz system copy-database` names it (imp #171); copies from before that rename say migration
copy_migration="$(sed -n 's/^lastMigration //p' "$copy/COPY-INFO")"
if [ -z "$copy_migration" ]; then
  copy_migration="$(sed -n 's/^migration //p' "$copy/COPY-INFO")"
fi
[ -n "$copy_image" ] && [ -n "$copy_migration" ] || fail "COPY-INFO lacks the image or the migration"
[ "$("$sqlite" "$copy/imp.sqlite" 'SELECT name FROM kysely_migration ORDER BY name DESC LIMIT 1;')" = "$copy_migration" ] ||
  fail "the copy's newest migration differs from COPY-INFO"

step "check the host"
if [ -n "$roll_back" ]; then
  # a migration in progress ends first
  "$systemctl" stop "${units[@]}" || fail "cannot stop imp-host"
fi
for unit in "${units[@]}"; do
  unit_state="$("$systemctl" show -p ActiveState --value "$unit")" || fail "cannot read $unit's state"
  case "$unit_state" in
    inactive | failed) ;;
    *) fail "$unit is $unit_state, not stopped; run: systemctl stop ${units[*]}" ;;
  esac
done
containers="$(podman ps --format '{{.Names}}')" || fail "cannot list podman containers"
for unit in "${units[@]}"; do
  if grep -qx "$unit" <<< "$containers"; then
    fail "the $unit container still runs; stop it before a restore"
  fi
done
if [ -n "$roll_back" ]; then
  target="$generation"
  [ -x "$target/bin/switch-to-configuration" ] || fail "$target is no system"
else
  [[ "$generation" =~ ^[0-9]+$ ]] || fail "the generation must be a number, such as 14"
  target="$profiles/system-$generation-link"
  [ -x "$target/bin/switch-to-configuration" ] || fail "generation $generation does not exist"
fi
target_unit="$target/etc/systemd/system/imp-host.service"
# imp before 6.0.0 ran imp-host under Docker, which this script neither lists nor inspects
grep -q '/bin/podman run ' "$target_unit" ||
  fail "generation $generation runs imp-host without Podman; restore only to a generation of imp 6.0.0 or later"
target_image="$(grep -o 'ghcr.io/zgeoff/imp-host:[^ ;]*' "$target_unit" | head -1)"
[ "$(image_by_digest "$target_image")" = "$(image_by_digest "$copy_image")" ] ||
  fail "generation $generation runs $target_image, but the copy is from $copy_image"
if findmnt -rn -S "$dataset" > /dev/null; then
  fail "$dataset is already mounted"
fi

step "mount $dataset"
mnt="$(mktemp -d /run/impd-restore.XXXXXX)"
mount -t zfs "$dataset" "$mnt"
mounted=true
cleanup() {
  if [ -n "${staged:-}" ] && [ -e "$staged" ]; then
    rm -f "$staged"
  fi
  if [ -n "${scratch:-}" ]; then
    rm -rf "$scratch"
  fi
  if [ "${mounted:-false}" = true ]; then
    umount "$mnt" || echo "restore-impd-db: $dataset is still mounted at $mnt; unmount it by hand" >&2
  fi
  rmdir "$mnt" 2> /dev/null || true
}
trap cleanup EXIT
db="$mnt/db"
[ -f "$db/imp.sqlite" ] || fail "$db/imp.sqlite is missing; is $dataset impd's dataset?"
umask 077

# copy_to_scratch: the stopped database and its WAL in $scratch, to read there, because opening a
# database in WAL mode writes beside it
copy_to_scratch() {
  if [ -n "${scratch:-}" ]; then
    return
  fi
  install -d -m 0700 "$backups"
  scratch="$(mktemp -d "$backups/.read.XXXXXX")"
  cp "$db/imp.sqlite" "$scratch/imp.sqlite"
  if [ -e "$db/imp.sqlite-wal" ]; then
    cp "$db/imp.sqlite-wal" "$scratch/imp.sqlite-wal"
  fi
}

# read_migrations <database>: every migration it had, from both of impd's lists, of which an older
# database has only the first
read_migrations() {
  local lists
  lists="$("$sqlite" "$1" "SELECT name FROM sqlite_master WHERE name IN ('kysely_migration', 'kysely_migration_durable') ORDER BY name;")" || return
  while read -r list; do
    "$sqlite" "$1" "SELECT name FROM $list ORDER BY name;" || return
  done <<< "$lists"
}

copy_migrations="$(read_migrations "$copy/imp.sqlite")"

if [ -n "$roll_back" ]; then
  step "compare the migrations"
  copy_to_scratch
  if migrations="$(read_migrations "$scratch/imp.sqlite" 2> "$scratch/error")"; then
    if [ "$migrations" = "$copy_migrations" ]; then
      echo "the database has the migrations of $copy, so it stays"
      exit 0
    fi
  # SQLITE_CORRUPT and SQLITE_NOTADB, which sqlite3 names in its message in every version, and in its
  # exit status only in some: no impd can start on such a database, so the copy replaces it
  elif grep -qE '\((11|26)\)$' "$scratch/error"; then
    echo "sqlite3 finds the database damaged, so the copy replaces it"
  else
    # any other failure says nothing of the database, which the older impd may still open
    fail "cannot read the database's migrations: $(cat "$scratch/error")"
  fi
fi

step "preserve the stopped database"
saved="$backups/pre-restore-$(date -u +%Y%m%dT%H%M%S)"
install -d -m 0700 "$backups"
mkdir -m 0700 "$saved"
for file in imp.sqlite imp.sqlite-wal imp.sqlite-shm; do
  if [ -e "$db/$file" ]; then
    cp -p "$db/$file" "$saved/$file"
    chmod go= "$saved/$file"
  fi
done
# impd deletes, at start, every secret value no database row names: an older copy would lose
# newer secrets, so their values are saved too, to re-add by hand (imp #171)
if [ -d "$mnt/secrets" ]; then
  cp -a "$mnt/secrets" "$saved/secrets"
  chmod -R go= "$saved/secrets"
fi
# flush the backups filesystem (not tank/imp) before anything on the pool changes, then
# compare each saved file with its original again
sync -f "$saved"
if [ -d "$mnt/secrets" ]; then
  diff -r "$mnt/secrets" "$saved/secrets" > /dev/null || fail "the saved secrets differ from the originals"
fi
for file in imp.sqlite imp.sqlite-wal imp.sqlite-shm; do
  if [ -e "$db/$file" ]; then
    "$cmp" -s "$db/$file" "$saved/$file" || fail "the saved $file differs from the original"
  fi
done
echo "saved: $saved"
state="the original database is saved in $saved; nothing was started or switched"

source="$copy/imp.sqlite"
marks=""
# Before the migrations that the two tests below name, impd kept no artifact for a sleeping imp's
# memory, and no operations. A copy that has one and not its tables fails here, with nothing changed.
if grep -qx '053_add_artifacts' <<< "$copy_migrations"; then
  step "mark the memories used since the copy"
  # one "imp:<imp> <artifact> <disk size> <grow pending>" line for each imp that sleeps with a memory
  read_memories="SELECT artifact_tags.scope || ' ' || artifact_tags.artifact_id || ' ' || imps.disk_bytes || ' ' || imps.disk_grow_pending
FROM artifact_tags JOIN imps ON artifact_tags.scope = 'imp:' || imps.id WHERE artifact_tags.name = 'sleep';"
  copy_memories="$("$sqlite" "$copy/imp.sqlite" "$read_memories")"
  copy_to_scratch
  # impd 9 keeps the 'sleep' tag as the label of a hold in file_holds, and takes it off at the same
  # points. Its migration 103 drops artifact_tags.
  read_unused_memories="$read_memories"
  if [ "$("$sqlite" "$scratch/imp.sqlite" "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'file_holds';")" = file_holds ]; then
    read_unused_memories="SELECT file_holds.holder || ' ' || file_holds.artifact_id || ' ' || imps.disk_bytes || ' ' || imps.disk_grow_pending
FROM file_holds JOIN imps ON file_holds.holder = 'imp:' || imps.id WHERE file_holds.label = 'sleep';"
  fi
  if ! unused_memories="$("$sqlite" "$scratch/imp.sqlite" "$read_unused_memories")"; then
    unused_memories=""
    echo "cannot read which memories the replaced database left unused, so every memory of the copy counts as used"
  fi
  used_count=0
  while read -r memory; do
    if [ -z "$memory" ] || grep -qxF -- "$memory" <<< "$unused_memories"; then
      continue
    fi
    [[ "$memory" =~ ^imp:[A-Za-z0-9_-]+\ [A-Za-z0-9_-]+\ [0-9]+\ [0-9]+$ ]] || fail "a memory of the copy has an ID that this script does not know"
    read -r holder artifact _ <<< "$memory"
    # what impd writes when a guest resumes from the memory: the imp holds it, and no tag names it
    marks+="INSERT OR IGNORE INTO artifact_holders (artifact_id, holder) VALUES ('$artifact', '$holder');
DELETE FROM artifact_tags WHERE scope = '$holder' AND name = 'sleep';
"
    used_count=$((used_count + 1))
  done <<< "$copy_memories"
  echo "imps that lose the memory they slept with, and boot from their disks: $used_count"
fi
if grep -qx 'durable_002_create_operations' <<< "$copy_migrations"; then
  step "end the operations that were open at the copy"
  open_count="$("$sqlite" "$copy/imp.sqlite" "SELECT count(*) FROM operations WHERE state IN ('queued', 'running');")"
  if [ "$open_count" -gt 0 ]; then
    marks+="UPDATE operations SET state = 'failed', error_code = 'DATABASE_PUT_BACK',
error_message = 'the database was put back from a copy taken while this ran',
ended_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000 WHERE state IN ('queued', 'running');
"
  fi
  echo "operations that were open at the copy, and are now failed: $open_count"
fi
if [ -n "$marks" ]; then
  source="$saved/put-back.sqlite"
  cp "$copy/imp.sqlite" "$source"
  "$sqlite" -bail "$source" "BEGIN;
$marks
COMMIT;"
fi

step "stage and check the copy"
staged="$db/imp.sqlite.restore"
cp "$source" "$staged"
chown --reference="$db/imp.sqlite" "$staged"
chmod --reference="$db/imp.sqlite" "$staged"
"$cmp" -s "$source" "$staged" || fail "the staged file differs from the copy"
[ "$("$sqlite" "file:$staged?mode=ro&immutable=1" 'PRAGMA integrity_check;')" = ok ] ||
  fail "the staged file fails integrity_check"
sync -f "$staged"

step "publish"
rm -f "$db/imp.sqlite-wal" "$db/imp.sqlite-shm"
if ! mv -f "$staged" "$db/imp.sqlite"; then
  # the database without its WAL can lack the newest writes, and impd would start on it
  for file in imp.sqlite-wal imp.sqlite-shm; do
    if [ -e "$saved/$file" ]; then cp -p "$saved/$file" "$db/$file"; fi
  done
  fail "the copy could not go in place"
fi
sync -f "$db/imp.sqlite"
"$cmp" -s "$source" "$db/imp.sqlite" || fail "the published database differs from the copy"
state="the copy is in place (the original is in $saved); nothing was started or switched"

step "unmount"
trap - EXIT
if [ -n "${scratch:-}" ]; then
  rm -rf "$scratch"
fi
umount "$mnt" || fail "cannot unmount $mnt"
mounted=false
rmdir "$mnt"

if [ -n "$roll_back" ]; then
  echo "put back $copy (migration $copy_migration); the replaced database is in $saved"
  exit 0
fi

state="the copy is in place (the original is in $saved); the switch or start did not finish"
starting=true
step "activate generation $generation"
# compare with the running system, not the profile: after `nixos-rebuild boot` the profile can
# name the target while the host still runs a newer generation
if [ "$(readlink -f "${CURRENT_SYSTEM:-/run/current-system}")" != "$(readlink -f "$target")" ]; then
  nix-env -p "$profiles/system" --set "$target"
  "$target/bin/switch-to-configuration" switch
fi

step "start"
"$systemctl" start imp-host
# imp-host is Type=exec: the start returns once podman run has begun, before the container
# exists, so wait for it
running_image=""
for _ in $(seq "$start_wait"); do
  running_image="$(podman inspect imp-host --format '{{.Config.Image}}' 2> /dev/null)" && break
  running_image=""
  "$start_sleep" 1
done
[ -n "$running_image" ] || fail "no imp-host container appeared within $start_wait s of the start"
[ "$(image_by_digest "$running_image")" = "$(image_by_digest "$copy_image")" ] ||
  fail "imp-host runs $running_image, not the copy's $copy_image"
echo "restored $copy (migration $copy_migration) on generation $generation; the replaced database is in $saved"
