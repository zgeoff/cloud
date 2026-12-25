# shellcheck shell=bash
# The two steps of host-state-backup.nix around restic.
#
#   host-state-backup stage [database:<name>=<path>]... [json:<name>=<folder>]...
#   host-state-backup record
#
# stage copies the sources into $STAGE_DIR/<name>/, which restic then stores. A database is copied
# through SQLite's backup, so the copy is whole while its service writes, and the copy must pass
# integrity_check. A path with a * in its folder must match exactly one folder. A json folder gives
# every *.json file in it. A source that isn't there fails the run, so no source is left out in
# silence.
#
# record writes when the last backup succeeded as a node-exporter textfile metric.
#
# Inputs, set by the module: STAGE_DIR (stage), TEXTFILE_DIR (record).
shopt -s nullglob

fail() {
  echo "host-state-backup: $1" >&2
  exit 1
}

# copy_database <name> <path or pattern>
copy_database() {
  local name="$1" source="$2" pattern folders copy check
  if [[ "$source" == *'*'* ]]; then
    pattern=$(dirname "$source")
    local IFS=
    # shellcheck disable=SC2206 # no word splitting with an empty IFS, so the expansion only globs
    folders=($pattern)
    if [ "${#folders[@]}" != 1 ] || [ ! -d "${folders[0]}" ]; then
      fail "$name: $pattern matches ${#folders[@]} folders, not one"
    fi
    source="${folders[0]}/$(basename "$source")"
  fi
  # sqlite3 would make an empty database at a missing path
  [ -f "$source" ] || fail "$name: no database at $source"

  mkdir "$STAGE_DIR/$name"
  copy="$STAGE_DIR/$name/$(basename "$source")"
  # The read transaction gives the backup one point in time to read, so a service that keeps writing
  # doesn't make it start again. As root, SQLite gives a -wal or -shm file that it creates to the
  # database's own owner and mode, so the service can still open them.
  sqlite3 -bail "$source" '.timeout 60000' 'BEGIN' 'SELECT count(*) FROM sqlite_schema' \
    ".backup '$copy'" > /dev/null || fail "$name: cannot copy $source"
  # integrity_check exits 0 on a damaged database, so its answer decides
  check=$(sqlite3 -bail "$copy" 'PRAGMA integrity_check') || fail "$name: cannot check the copy"
  [ "$check" = ok ] || fail "$name: the copy of $source fails its integrity check: $check"
}

# copy_json <name> <folder>
copy_json() {
  local name="$1" folder="$2" files
  [ -d "$folder" ] || fail "$name: no folder at $folder"
  files=("$folder"/*.json)
  [ "${#files[@]}" != 0 ] || fail "$name: no *.json file in $folder"
  mkdir "$STAGE_DIR/$name"
  cp "${files[@]}" "$STAGE_DIR/$name/"
}

stage() {
  local source kind entry
  umask 077
  rm -rf "$STAGE_DIR"
  mkdir -p "$STAGE_DIR"
  # SQLite's temporary files stay in memory beside the copies
  export SQLITE_TMPDIR="$STAGE_DIR"
  for source in "$@"; do
    kind="${source%%:*}"
    entry="${source#*:}"
    case "$kind" in
      database) copy_database "${entry%%=*}" "${entry#*=}" ;;
      json) copy_json "${entry%%=*}" "${entry#*=}" ;;
      *) fail "unknown source $source" ;;
    esac
  done
}

record() {
  local tmp
  tmp=$(mktemp -p "$TEXTFILE_DIR" .host_state_backup.XXXXXX)
  printf '%s\n' \
    '# HELP host_state_backup_last_success_timestamp_seconds When the host state was last backed up.' \
    '# TYPE host_state_backup_last_success_timestamp_seconds gauge' \
    "host_state_backup_last_success_timestamp_seconds $(date +%s)" > "$tmp"
  chmod 0644 "$tmp"
  mv "$tmp" "$TEXTFILE_DIR/host_state_backup.prom"
}

case "${1:-}" in
  stage)
    shift
    stage "$@"
    ;;
  record) record ;;
  *) fail "usage: host-state-backup stage <source>... | record" ;;
esac
