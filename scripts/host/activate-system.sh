#!/usr/bin/env bash
# Activates a copied NixOS system on the host, or rolls a failed one back, under the lock that every
# switch goes through. The switch sends it on ssh's stdin and runs it as the transient unit
# switch-geoffcloud, so it survives a dropped ssh session (scripts/switch-geoffcloud.sh):
#
#   bash activate-system.sh <system> <commit> [<expected commit> [<copy of impd's database>]]
#   bash activate-system.sh --roll-back <failed system> <failed commit>
#
# Under an exclusive lock on $LOCK_FILE, which no second switch takes while one runs, an activation:
#
# 1. refuses (exit 70) when <expected commit> is given and the host records another commit for its
#    running system than that. $STATE_DIR/switches holds one "<commit> <store path>" line per
#    switch, and the last line that names the running system's path holds its commit. A switch
#    passes the commit that deployed/host held when it started, so a run for an older commit never
#    replaces the system of a newer switch, whoever ran it, and a host that records nothing for its
#    running system refuses too;
# 2. writes "<commit> <store path>" of the running system to $STATE_DIR/previous, the system a
#    rollback returns to, with "unknown" when the host records no commit for it;
# 3. points the system profile at <system>, so a boot after a failed activation still picks it;
# 4. records "<commit> <system>" in $STATE_DIR/switches, which the host's build lag check reads
#    (nixos/modules/host-build-lag.sh), because the store path does not hold the commit. Just before,
#    it writes the copy that the switch took of impd's database to $STATE_DIR/impd-copy, or removes
#    that file when the switch took none, so the file always belongs to the last recorded switch;
# 5. runs the system's switch-to-configuration switch, with the lock's descriptor closed so no unit
#    that the activation starts keeps the lock.
#
# A rollback refuses (exit 70) unless the last line of $STATE_DIR/switches is the failed switch's
# own, so it never undoes a later switch, and fails (exit 1) when $STATE_DIR/previous names no
# system. It has the failed system put back the atc daemon's database from before its atc migrated it
# (nixos/modules/atc-daemon-database.sh). When $STATE_DIR/impd-copy names a copy of impd's
# database, it has the failed system put that back too, if its impd migrated the database
# (nixos/packages/impd-db-tools/restore-impd-db.sh). It goes on when either fails. It then points the
# profile back at the previous system, records it, and switches to it. It reads neither the running system nor the profile, so it works after an activation that failed
# partway, such as in the boot loader's install.
#
# It exits 75 without waiting when another switch holds the lock, and with the failure's status
# when a step fails. A failed run is recorded on the host (nixos/modules/switch-alert.nix). With no
# expected commit, as when origin has no deployed/host tag, step 1 is skipped. A wrong argument
# count is a usage error (exit 2).
#
# Inputs, set by the unit's environment or the defaults: STATE_DIR (/var/lib/host-build-lag),
# LOCK_FILE (/run/lock/switch-geoffcloud.lock), PROFILE (/nix/var/nix/profiles/system),
# CURRENT_SYSTEM (/run/current-system), and TEXTFILE_DIR, node-exporter's textfile folder, which the
# switch reads from packages/topology; with none, or none on the host, no success is recorded.
set -euo pipefail

usage="usage: activate-system.sh <system> <commit> [<expected commit> [<copy of impd's database>]] | --roll-back <failed system> <failed commit>"
roll_back=
if [ "${1:-}" = --roll-back ]; then
  roll_back=1
  shift
  if [ "$#" != 2 ]; then
    echo "$usage" >&2
    exit 2
  fi
elif [ "$#" -lt 2 ] || [ "$#" -gt 4 ]; then
  echo "$usage" >&2
  exit 2
fi
system="$1"
commit="$2"
expected="${3:-}"
state_dir="${STATE_DIR:-/var/lib/host-build-lag}"
lock_file="${LOCK_FILE:-/run/lock/switch-geoffcloud.lock}"
profile="${PROFILE:-/nix/var/nix/profiles/system}"
current_system="${CURRENT_SYSTEM:-/run/current-system}"
textfile_dir="${TEXTFILE_DIR:-}"

mkdir -p "$(dirname "$lock_file")" "$state_dir"
exec 9> "$lock_file"
if ! flock -n 9; then
  echo "refused: another switch holds $lock_file" >&2
  exit 75
fi

# An activation appends "<unit invocation> <start> <commit>" to $state_dir/attempts under the lock,
# so both outcomes of one attempt carry its start, and a later attempt always records a later time:
# the success below, and the failure that nixos/modules/switch-alert.sh records when the unit fails.
# The failure finds its attempt by the invocation that systemd gives the failed unit, so a retry that
# starts before the failure is recorded never lends it its own start. The file keeps the last 20
# attempts. A rollback keeps the failed attempt's record.
#
# The start is in seconds to the microsecond, and always after the last recorded attempt's, by a
# microsecond when the clock reads no later: HostSwitchFailed orders a failure and a success by
# their starts, so two attempts in one second, or across a clock step, never tie.
now="$(date +%s.%6N)"
last_started=""
if [ -f "$state_dir/attempts" ]; then
  last_started="$(awk 'END { print $2 }' "$state_dir/attempts")"
fi
started="$(awk -v now="$now" -v last="${last_started:-0}" \
  'BEGIN { if (now + 0 > last + 0) printf "%.6f", now; else printf "%.6f", last + 0.000001 }')"
if [ -z "$roll_back" ] && [ -n "${INVOCATION_ID:-}" ]; then
  {
    if [ -f "$state_dir/attempts" ]; then tail -n 19 "$state_dir/attempts"; fi
    echo "$INVOCATION_ID $started $commit"
  } > "$state_dir/attempts.new"
  mv -T "$state_dir/attempts.new" "$state_dir/attempts"
fi

# switch_to <system> <commit> [<copy of impd's database>]: steps 3 to 5
switch_to() {
  nix-env -p "$profile" --set "$1"
  if [ -n "${3:-}" ]; then
    echo "$3" > "$state_dir/impd-copy"
  else
    rm -f "$state_dir/impd-copy"
  fi
  echo "$2 $1" >> "$state_dir/switches"
  "$1/bin/switch-to-configuration" switch 9>&-
}

if [ -n "$roll_back" ]; then
  last=""
  if [ -f "$state_dir/switches" ]; then last="$(tail -n 1 "$state_dir/switches")"; fi
  if [ "$last" != "$commit $system" ]; then
    echo "refused: the host's last switch is '${last:-none}', not the failed $commit $system, so a later switch ran" >&2
    exit 70
  fi
  previous=""
  if [ -f "$state_dir/previous" ]; then previous="$(cat "$state_dir/previous")"; fi
  read -r previous_commit previous_system <<< "$previous" || true
  if [ -z "${previous_system:-}" ] || [ ! -d "$previous_system" ]; then
    echo "the host names no previous system to roll back to (${previous:-none})" >&2
    exit 1
  fi
  # A newer atc in the failed system may have migrated the daemon's database, and the previous atc
  # refuses to start on that. The previous system can lack the tool, so this runs the failed one's. The
  # activation wrote $state_dir/previous as it began, so a copy from then on is its own.
  atc_database="$system/sw/bin/atc-daemon-database"
  if [ -x "$atc_database" ]; then
    "$atc_database" roll-back "$(date -u -r "$state_dir/previous" +%Y%m%dT%H%M%SZ)" >&2 ||
      echo "atc's database was not put back, so check atc-daemon after the rollback" >&2
  fi
  # a switch that took no copy records none, and then imp-host is left alone
  if [ -f "$state_dir/impd-copy" ]; then
    "$system/sw/bin/restore-impd-db" --roll-back "$(cat "$state_dir/impd-copy")" "$previous_system" >&2 ||
      echo "impd's database was not put back, so the older impd may stay down; put it back by hand (docs/runbooks/restore-geoff-cloud.md)" >&2
  fi
  switch_to "$previous_system" "$previous_commit"
  exit 0
fi

running="$(readlink -f "$current_system")"
recorded=""
if [ -f "$state_dir/switches" ]; then
  recorded="$(while read -r line_commit line_path; do
    if [ "$line_path" = "$running" ]; then echo "$line_commit"; fi
  done < "$state_dir/switches" | tail -n 1)"
fi
if [ -n "$expected" ] && [ "$recorded" != "$expected" ]; then
  echo "refused: the host records ${recorded:-no commit} for its running system $running, but deployed/host held $expected when this switch started; a newer switch ran, or the tag is stale" >&2
  exit 70
fi

echo "${recorded:-unknown} $running" > "$state_dir/previous"
switch_to "$system" "$commit" "${4:-}"

# the success that the Grafana rule HostSwitchFailed weighs against nixos/modules/switch-alert.sh's
# record of a failure, on a host whose node-exporter reads a textfile folder. The record is written
# in $state_dir, which only root can write, and moved into the folder in one rename. A failed write
# only logs: the system activated, and failing here would roll a healthy switch back.
record_success() {
  local tmp
  tmp=$(mktemp -p "$state_dir" .host_switch_success.XXXXXX) || return 1
  printf '%s\n' \
    '# HELP host_switch_last_success_timestamp_seconds When the last host switch activation that passed started.' \
    '# TYPE host_switch_last_success_timestamp_seconds gauge' \
    "host_switch_last_success_timestamp_seconds{commit=\"$commit\"} $started" > "$tmp" ||
    {
      rm -f "$tmp"
      return 1
    }
  if ! chmod 0644 "$tmp" || ! mv --no-copy -T "$tmp" "$textfile_dir/host_switch_success.prom"; then
    rm -f "$tmp"
    return 1
  fi
}
if [ -d "$textfile_dir" ] && ! record_success; then
  echo "activate-system: recording the switch's success in $textfile_dir failed" >&2
fi
