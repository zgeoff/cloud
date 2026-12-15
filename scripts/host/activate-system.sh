#!/usr/bin/env bash
# Activates a copied NixOS system on the host, under the lock that every switch goes through. The
# switch sends it on ssh's stdin and runs it as the transient unit switch-geoffcloud, so it
# survives a dropped ssh session (scripts/switch-geoffcloud.sh):
#
#   bash activate-system.sh <system> <commit> [<expected commit>]
#
# Under an exclusive lock on $LOCK_FILE, which no second switch takes while one runs, it:
#
# 1. refuses (exit 70) when <expected commit> is given and the host records another commit for its
#    running system than that. $STATE_DIR/switches holds one "<commit> <store path>" line per
#    switch, and the last line that names the running system's path holds its commit. An unattended
#    switch passes the commit that deployed/host held when it started, so a run for an older commit
#    never replaces the system of a newer switch, whoever ran it, and a host that records nothing
#    for its running system refuses too;
# 2. points the system profile at <system>, so a boot after a failed activation still picks it;
# 3. records "<commit> <system>" in $STATE_DIR/switches, which the host's build lag check reads
#    (nixos/modules/host-build-lag.sh), because the store path does not hold the commit;
# 4. runs the system's switch-to-configuration switch, with the lock's descriptor closed so no unit
#    that the activation starts keeps the lock.
#
# It exits 75 without waiting when another switch holds the lock, and with the failure's status
# when a step fails. A failed run alerts from the host (nixos/modules/switch-alert.nix). With no
# expected commit, as when origin has no deployed/host tag, step 1 is skipped. A wrong argument count is a usage
# error (exit 2).
#
# Inputs, set by the unit's environment or the defaults: STATE_DIR (/var/lib/host-build-lag),
# LOCK_FILE (/run/lock/switch-geoffcloud.lock), PROFILE (/nix/var/nix/profiles/system) and
# CURRENT_SYSTEM (/run/current-system).
set -euo pipefail

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  echo "usage: activate-system.sh <system> <commit> [<expected commit>]" >&2
  exit 2
fi
system="$1"
commit="$2"
expected="${3:-}"
state_dir="${STATE_DIR:-/var/lib/host-build-lag}"
lock_file="${LOCK_FILE:-/run/lock/switch-geoffcloud.lock}"
profile="${PROFILE:-/nix/var/nix/profiles/system}"
current_system="${CURRENT_SYSTEM:-/run/current-system}"

mkdir -p "$(dirname "$lock_file")"
exec 9> "$lock_file"
if ! flock -n 9; then
  echo "refused: another switch holds $lock_file" >&2
  exit 75
fi

if [ -n "$expected" ]; then
  running="$(readlink -f "$current_system")"
  recorded=""
  if [ -f "$state_dir/switches" ]; then
    recorded="$(while read -r line_commit line_path; do
      if [ "$line_path" = "$running" ]; then echo "$line_commit"; fi
    done < "$state_dir/switches" | tail -n 1)"
  fi
  if [ "$recorded" != "$expected" ]; then
    echo "refused: the host records ${recorded:-no commit} for its running system $running, but deployed/host held $expected when this switch started; a newer switch ran, or the tag is stale" >&2
    exit 70
  fi
fi

nix-env -p "$profile" --set "$system"
mkdir -p "$state_dir"
echo "$commit $system" >> "$state_dir/switches"
"$system/bin/switch-to-configuration" switch 9>&-
