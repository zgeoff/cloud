#!/usr/bin/env bash
# Holds an unattended host switch whose activation would interrupt what the owner must see, or
# whose plan it cannot read. switch-geoffcloud.sh --unattended runs it after the copy and before it
# sets the profile, with what the copied system's `switch-to-configuration dry-activate` printed on
# stdin, then the end line "dry-activate exited 0", which it adds only once dry-activate exited 0:
#
#   bash scripts/check-switch-plan.sh < <dry-activate output, then "dry-activate exited 0">
#
# It reads the "would" lines that switch-to-configuration-ng's dry-activate prints (nixpkgs
# 4feb8eb8bf30f323a8a5d285f14ee51d6a7197b1, pkgs/by-name/sw/switch-to-configuration-ng/src/main.rs,
# lines 2009-2189), each unit list sorted and joined with ", ", and never empty:
#
#   would stop the following units: <units>                 a unit outside the allowlist holds
#   would NOT stop the following changed units: <units>      skipped, so it counts for nothing
#   would stop swap device: <device>                        holds
#   would activate the configuration...                     must appear once
#   would restart systemd                                   holds: systemd re-executes itself
#   would reload the following units: <units>               a unit outside the allowlist holds,
#                                                           a mount among them, which remounts
#   would restart the following units: <units>              a unit outside the allowlist holds
#   would start the following units: <units>                interrupts nothing
#
# Any other line that starts with "would" holds, and so does a list that is not names joined by
# ", ", a list that names a unit twice, and an activate line or a kind of unit list that appears
# more than once. A line that does not start with "would" is the output of the system's own
# dry-activate script or a notice, and counts for nothing. dry-activate prints no line after its last list, so a plan cut short
# reads the same as one that changes no unit; it exits 0 only after it printed every list, so the
# end line tells the two apart, and its absence holds.
#
# It exits 0, and prints nothing, when nothing holds. It exits 3 and prints a "held: <why>" line
# for each problem on stderr otherwise. An argument is a usage error (exit 2).
set -euo pipefail

# A unit joins this list only with the reason its restart interrupts nothing the owner must see.
allowed=(
  # nixie's model gateway: a restart ends the replies in progress, up to 30 s, and the client
  # retries them. The gateway keeps no state beyond its spend files.
  model-gateway.service
)
end_line="dry-activate exited 0"

if [ "$#" != 0 ]; then
  echo "usage: check-switch-plan.sh < <dry-activate output, then \"$end_line\">" >&2
  exit 2
fi

is_allowed() {
  local unit
  for unit in "${allowed[@]}"; do
    if [ "$unit" = "$1" ]; then return 0; fi
  done
  return 1
}

seen=()
# note_once <kind>: returns 1, and records a problem for the current line, when a line of this kind
# came before. dry-activate prints the activate line and each kind of unit list at most once.
note_once() {
  local kind
  for kind in "${seen[@]}"; do
    if [ "$kind" = "$1" ]; then
      problems+=("held: the dry-activate output has a line it prints once more than once, so the plan cannot be read: $line")
      return 1
    fi
  done
  seen+=("$1")
}

complete=
last=
problems=()
held_units=()
while IFS= read -r line; do
  line="${line%$'\r'}"
  last="$line"
  if [[ "$line" =~ ^would\ (stop|reload|restart|start|NOT\ stop)\ the\ following\ (changed\ )?units:(\ (.*))?$ ]]; then
    verb="${BASH_REMATCH[1]}"
    # only the skip line names its units "changed", and it always does
    if { [ -n "${BASH_REMATCH[2]}" ] && [ "$verb" != "NOT stop" ]; } ||
      { [ -z "${BASH_REMATCH[2]}" ] && [ "$verb" = "NOT stop" ]; }; then
      problems+=("held: the dry-activate output has a line the check does not know, so the plan cannot be read: $line")
      continue
    fi
    list="${BASH_REMATCH[4]}"
    if ! note_once "$verb"; then continue; fi
    if [[ ! "$list" =~ ^[^\ ,]+(,\ [^\ ,]+)*$ ]]; then
      problems+=("held: the dry-activate output has a unit list with an empty name, so the plan cannot be read: $line")
      continue
    fi
    units=()
    while [[ "$list" == *", "* ]]; do
      units+=("${list%%, *}")
      list="${list#*, }"
    done
    units+=("$list")
    if [ -n "$(printf '%s\n' "${units[@]}" | LC_ALL=C sort | uniq -d)" ]; then
      problems+=("held: the dry-activate output has a unit list that names a unit twice, so the plan cannot be read: $line")
      continue
    fi
    if [ "$verb" = start ] || [ "$verb" = "NOT stop" ]; then continue; fi
    for unit in "${units[@]}"; do
      if ! is_allowed "$unit"; then
        held_units+=("$unit ($line)")
      fi
    done
  elif [ "$line" = "would activate the configuration..." ]; then
    if ! note_once activate; then continue; fi
    complete=1
  elif [ "$line" = "would restart systemd" ]; then
    problems+=("held: the activation would restart systemd, which re-executes the service manager of every unit")
  elif [[ "$line" == "would stop swap device: "* ]]; then
    problems+=("held: the activation would stop a swap device: ${line#would stop swap device: }")
  elif [[ "$line" == would* ]]; then
    problems+=("held: the dry-activate output has a line the check does not know, so the plan cannot be read: $line")
  fi
done

if [ -z "$complete" ]; then
  echo "held: the dry-activate output has no \"would activate the configuration...\" line, so the plan cannot be read" >&2
  exit 3
fi
if [ "$last" != "$end_line" ]; then
  echo "held: the dry-activate output does not end with \"$end_line\", which its caller adds once dry-activate exits 0, so the plan may be cut short" >&2
  exit 3
fi
if [ "${#problems[@]}" != 0 ] || [ "${#held_units[@]}" != 0 ]; then
  {
    if [ "${#problems[@]}" != 0 ]; then printf '%s\n' "${problems[@]}"; fi
    if [ "${#held_units[@]}" != 0 ]; then
      echo "held: the activation would stop, restart or reload a unit outside the allowlist, which can interrupt what the owner must see:"
      printf '  %s\n' "${held_units[@]}"
    fi
  } >&2
  exit 3
fi
