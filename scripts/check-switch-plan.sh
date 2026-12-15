#!/usr/bin/env bash
# Holds an unattended host switch whose activation would stop or restart a unit that the owner must
# see go. switch-geoffcloud.sh --unattended runs it after the copy and before it sets the profile,
# with what the copied system's `switch-to-configuration dry-activate` printed on stdin:
#
#   bash scripts/check-switch-plan.sh < <dry-activate output>
#
# dry-activate lists the units the switch would stop in a "would stop the following units: " line
# and the units it would restart in a "would restart the following units: " line, each list joined
# with ", " (check-k3s-restart.sh holds the source). A changed unit with stopIfChanged, the NixOS
# default, sits on the stop line, a unit without it on the restart line, and a removed unit on the
# stop line. A unit on a reload, start or "would NOT stop" line interrupts nothing, so those lines
# do not count.
#
# It exits 0, and prints nothing, when every unit on a stop or restart line is in the allowlist
# below. It exits 3 and prints "held: <why>" on stderr when a unit outside it would stop or
# restart, which covers k3s and the mounts it needs, sshd, tailscaled, the firewall and impd, and
# when the output holds no "would activate the configuration..." line, which every dry-activate
# prints, so an unreadable plan holds. An argument is a usage error (exit 2).
set -euo pipefail

# A unit joins this list only with the reason its restart interrupts nothing the owner must see.
allowed=(
  # nixie's model gateway: a restart ends the replies in progress, up to 30 s, and the client
  # retries them. The gateway keeps no state beyond its spend files.
  model-gateway.service
)

if [ "$#" != 0 ]; then
  echo "usage: check-switch-plan.sh < <dry-activate output>" >&2
  exit 2
fi

is_allowed() {
  local unit
  for unit in "${allowed[@]}"; do
    if [ "$unit" = "$1" ]; then return 0; fi
  done
  return 1
}

complete=
held_lines=()
while IFS= read -r line; do
  line="${line%$'\r'}"
  if [[ "$line" == "would activate the configuration"* ]]; then
    complete=1
  elif [[ "$line" =~ ^would\ (stop|restart)\ the\ following\ units:\ (.*)$ ]]; then
    IFS=, read -ra units <<< "${BASH_REMATCH[2]}"
    for unit in "${units[@]}"; do
      unit="${unit# }"
      if ! is_allowed "$unit"; then
        held_lines+=("$unit ($line)")
      fi
    done
  fi
done

if [ -z "$complete" ]; then
  echo "held: the dry-activate output has no \"would activate the configuration...\" line, so the plan cannot be read" >&2
  exit 3
fi
if [ "${#held_lines[@]}" != 0 ]; then
  {
    echo "held: the activation would stop or restart a unit outside the allowlist, which can interrupt what the owner must see:"
    printf '  %s\n' "${held_lines[@]}"
  } >&2
  exit 3
fi
