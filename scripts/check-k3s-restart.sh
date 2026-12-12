#!/usr/bin/env bash
# Warn of a host switch that would stop or restart k3s, because nixie and every other pod on the
# cluster depend on it and can stay down for minutes after it restarts. switch-geoffcloud.sh runs
# it after the copy and before the activation, with what the copied system's
# `switch-to-configuration dry-activate` printed on stdin:
#
#   bash scripts/check-k3s-restart.sh < <dry-activate output>
#
# dry-activate changes nothing on the host. It lists the units the switch would stop in a
# "would stop the following units: " line and the units it would restart in a "would restart
# the following units: " line, each list joined with ", " (nixpkgs'
# switch-to-configuration-ng, main.rs). A changed unit with stopIfChanged, the NixOS default,
# sits on the stop line and the start line, one without it on the restart line, and a removed
# unit on the stop line. A unit with restartIfChanged off sits on a "would NOT stop" line, and
# a stopped unit the switch starts sits on the start line only; neither interrupts k3s.
#
# It prints nothing when neither list holds k3s.service. When one does, it prints a warning line
# and the lines that hold k3s.service on stderr. Either way it exits 0, so the switch goes on. An
# argument is a usage error (exit 2).
set -euo pipefail

if [ "$#" != 0 ]; then
  echo "usage: check-k3s-restart.sh < <dry-activate output>" >&2
  exit 2
fi

held=()
while IFS= read -r line; do
  if [[ "$line" =~ ^would\ (stop|restart)\ the\ following\ units:\ (.*)$ ]]; then
    IFS=, read -ra units <<< "${BASH_REMATCH[2]}"
    for unit in "${units[@]}"; do
      if [ "${unit# }" = k3s.service ]; then
        held+=("$line")
        break
      fi
    done
  fi
done

if [ "${#held[@]}" = 0 ]; then
  exit 0
fi
{
  echo "warning: the switch interrupts k3s.service, and nixie can stay down for minutes after it; switching anyway:"
  printf '%s\n' "${held[@]}"
} >&2
