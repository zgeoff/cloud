# shellcheck shell=bash
# Keep copies of the atc daemon's database from before each new atc version ran, and put one back.
# A newer atc can migrate the database, and an older atc refuses to start on it.
#
#   atc-daemon-database save
#   atc-daemon-database roll-back <since>
#
# save runs as the atc user before each start of the daemon, so nothing writes the database. When
# $VERSION is not the version that $COPIES_DIR/last-version records, it copies atc.db, with its WAL,
# to $COPIES_DIR/<UTC time>-before-<version>/ beside the version that last-version held, keeps the newest $KEEP copies and records the version. A
# failed copy fails the start, while the older atc can still open the database.
#
# roll-back runs as root, and before the switch back to a system with an older atc, which starts the
# daemon again. <since> is a UTC time such as 20261224T093000Z, and the oldest copy from then on holds
# the database as the older atc left it. With no such copy, it changes nothing. Otherwise it stops the
# daemon, so a migration in progress ends first. When the copy has other migrations than the database,
# it moves the database to $COPIES_DIR/<UTC time>-replaced/ and puts the copy in its place. The older atc
# lists no session that started after the copy.
#
# Inputs, set by the module: STATE_DIR (the folder of atc.db), COPIES_DIR, VERSION, KEEP.
staged="$COPIES_DIR/.staged"

as_atc() {
  if [ "$(id -u)" = 0 ]; then
    runuser -u atc -- "$@"
  else
    "$@"
  fi
}

# the names of the copies, oldest first
list_copies() {
  if [ -d "$COPIES_DIR" ]; then
    find "$COPIES_DIR" -mindepth 1 -maxdepth 1 -type d -name '*-before-*' -printf '%f\n' | sort
  fi
}

# stage <folder>: a whole copy of the folder's database in $staged, which a rename then puts in place
stage() {
  as_atc rm -rf "$staged"
  as_atc mkdir "$staged"
  as_atc cp -p "$1/atc.db" "$staged/atc.db"
  if [ -e "$1/atc.db-wal" ]; then as_atc cp -p "$1/atc.db-wal" "$staged/atc.db-wal"; fi
}

# move_database <from folder> <to folder>
move_database() {
  local file
  for file in atc.db-shm atc.db-wal atc.db; do
    if [ -e "$1/$file" ]; then as_atc mv -T "$1/$file" "$2/$file"; fi
  done
}

read_migrations() {
  as_atc sqlite3 "$1/atc.db" 'select name from kysely_migration order by name'
}

save() {
  local last=""
  if [ -f "$COPIES_DIR/last-version" ]; then last=$(cat "$COPIES_DIR/last-version"); fi
  if [ "$last" = "$VERSION" ]; then return; fi

  mkdir -p "$COPIES_DIR"
  if [ -f "$STATE_DIR/atc.db" ]; then
    local copy
    copy="$COPIES_DIR/$(date -u +%Y%m%dT%H%M%SZ)-before-$VERSION"
    stage "$STATE_DIR"
    printf '%s\n' "$last" > "$staged/last-version"
    mv -T "$staged" "$copy"
    echo "atc-daemon-database: saved $copy"

    list_copies | head -n "-$KEEP" | while read -r old; do
      rm -rf "${COPIES_DIR:?}/$old"
    done
  fi
  printf '%s\n' "$VERSION" > "$COPIES_DIR/last-version"
}

roll_back() {
  local since="$1" names name copy=""
  names=$(list_copies)
  for name in $names; do
    if [[ ! "$name" < "$since" ]]; then
      copy="$COPIES_DIR/$name"
      break
    fi
  done
  if [ -z "$copy" ]; then
    echo "atc-daemon-database: no copy to put back from $since on"
    return
  fi

  systemctl stop atc-daemon.service
  # the older version then saves nothing at its start, and the version it replaces saves again
  as_atc cp "$copy/last-version" "$COPIES_DIR/last-version"

  local current saved aside
  current=$(read_migrations "$STATE_DIR")
  saved=$(read_migrations "$copy")
  if [ "$saved" = "$current" ]; then
    echo "atc-daemon-database: the database has the migrations of $copy, so it stays"
    return
  fi

  aside="$COPIES_DIR/$(date -u +%Y%m%dT%H%M%SZ)-replaced"
  stage "$copy"
  as_atc mkdir "$aside"
  move_database "$STATE_DIR" "$aside"
  move_database "$staged" "$STATE_DIR"
  as_atc rmdir "$staged"
  echo "atc-daemon-database: put back $copy and kept the newer database in $aside"
}

case "${1:-}" in
  save) save ;;
  roll-back) roll_back "${2:?give the UTC time to go back to, such as 20261224T093000Z}" ;;
  *)
    echo "usage: atc-daemon-database save | roll-back <since>" >&2
    exit 2
    ;;
esac
