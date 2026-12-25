#!/usr/bin/env bash
# Check that the atc daemon's unit is active on the host. switch-geoffcloud.sh runs it with its
# other checks on the home server, whose agent sessions that daemon runs:
#
#   bash scripts/check-atc-daemon-unit.sh <host>
#
# It prints one line and exits 0 when atc-daemon.service is active. It exits 1 and names the state
# that systemctl printed when it is not, or ssh's words when ssh fails.
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: check-atc-daemon-unit.sh <host>" >&2
  exit 2
fi
host="$1"

# is-active exits non-zero for every state but active, and prints the state either way
state="$(timeout 60 ssh -o BatchMode=yes "$host" "systemctl is-active atc-daemon.service")" || true
if [ "$state" != active ]; then
  echo "atc-daemon.service on $host is '${state:-unreadable}', not active" >&2
  exit 1
fi
echo "== atc-daemon is active"
