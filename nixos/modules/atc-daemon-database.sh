# shellcheck shell=bash
# Keep copies of the atc daemon's database from before each new atc version ran, and put one back.
# A newer atc can migrate the database, and an older atc refuses to start on it.
#
#   atc-daemon-database save
#   atc-daemon-database roll-back [<system>]
#
# save runs as the atc user before each start of the daemon, so nothing writes the database. When
# $VERSION is not the version that $COPIES_DIR/last-version records, it copies atc.db, with its WAL,
# to $COPIES_DIR/<UTC time>-before-<version>/, beside a file `system` that names the running NixOS
# system. It then keeps the newest $KEEP copies and records the version. A failed copy fails the start,
# while the database is still the old one.
#
# roll-back runs as root, and before the switch back to a system with an older atc. It takes the
# newest copy, or with <system> the newest one that system saved. When the
# database holds the same migrations as the copy, or there is no such copy, it changes nothing.
# Otherwise it stops the daemon, moves the database to $COPIES_DIR/<UTC time>-replaced/ and puts the
# copy in its place. The older atc then lists no session that started after the copy. The
# caller starts the daemon.
#
# Inputs, set by the module: STATE_DIR (the folder of atc.db), COPIES_DIR, VERSION, KEEP,
# CURRENT_SYSTEM (/run/current-system).
database_files=(atc.db atc.db-wal)

as_atc() {
  if [ "$(id -u)" = 0 ]; then
    runuser -u atc -- "$@"
  else
    "$@"
  fi
}

# list_copies <suffix pattern>: the names of the copies, oldest first
list_copies() {
  if [ -d "$COPIES_DIR" ]; then
    find "$COPIES_DIR" -mindepth 1 -maxdepth 1 -type d -name "$1" -printf '%f\n' | sort
  fi
}

# copy_database <from folder> <to folder>
copy_database() {
  local file
  for file in "${database_files[@]}"; do
    if [ -e "$1/$file" ]; then as_atc cp -p "$1/$file" "$2/$file"; fi
  done
}

read_migrations() {
  as_atc sqlite3 "$1" 'select name from kysely_migration order by name'
}

save() {
  local last=""
  if [ -f "$COPIES_DIR/last-version" ]; then last=$(cat "$COPIES_DIR/last-version"); fi
  if [ "$last" = "$VERSION" ]; then return; fi

  mkdir -p "$COPIES_DIR"
  if [ -f "$STATE_DIR/atc.db" ]; then
    local name staged="$COPIES_DIR/.staged"
    name="$(date -u +%Y%m%dT%H%M%SZ)-before-$VERSION"
    rm -rf "$staged"
    mkdir "$staged"
    copy_database "$STATE_DIR" "$staged"
    readlink -f "$CURRENT_SYSTEM" > "$staged/system"
    mv -T "$staged" "$COPIES_DIR/$name"
    echo "atc-daemon-database: saved $COPIES_DIR/$name"

    list_copies '*-before-*' | head -n "-$KEEP" | while read -r old; do
      rm -rf "${COPIES_DIR:?}/$old"
    done
  fi
  printf '%s\n' "$VERSION" > "$COPIES_DIR/last-version"
}

roll_back() {
  local system="$1" copy="" name
  while read -r name; do
    if [ -z "$system" ] || [ "$(cat "$COPIES_DIR/$name/system")" = "$system" ]; then
      copy="$COPIES_DIR/$name"
    fi
  done < <(list_copies '*-before-*')

  if [ -z "$copy" ]; then
    echo "atc-daemon-database: no copy to put back${system:+ from $system}"
    return
  fi

  local current saved
  current=$(read_migrations "$STATE_DIR/atc.db")
  saved=$(read_migrations "$copy/atc.db")
  if [ "$current" = "$saved" ]; then
    echo "atc-daemon-database: the database has the migrations of $copy, so it stays"
    return
  fi

  systemctl stop atc-daemon.service
  local aside
  aside="$COPIES_DIR/$(date -u +%Y%m%dT%H%M%SZ)-replaced"
  as_atc mkdir "$aside"
  copy_database "$STATE_DIR" "$aside"
  as_atc rm -f "$STATE_DIR/atc.db" "$STATE_DIR/atc.db-wal" "$STATE_DIR/atc.db-shm"
  copy_database "$copy" "$STATE_DIR"
  # the next start of the newer atc saves again
  as_atc rm -f "$COPIES_DIR/last-version"
  echo "atc-daemon-database: put back $copy and kept the newer database in $aside"
}

case "${1:-}" in
  save) save ;;
  roll-back) roll_back "${2:-}" ;;
  *)
    echo "usage: atc-daemon-database save | roll-back [<system>]" >&2
    exit 2
    ;;
esac
