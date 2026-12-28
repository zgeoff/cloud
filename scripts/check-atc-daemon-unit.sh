#!/usr/bin/env bash
# Check that the atc daemon runs on the host. switch-geoffcloud.sh runs it with its other checks on
# the home server, whose agent sessions that daemon runs:
#
#   bash scripts/check-atc-daemon-unit.sh <host>
#
# systemd calls the unit active as soon as the program starts, before it opens its database, so the
# check also waits up to a minute for the daemon to listen on its port. It prints one line and exits
# 0 when atc-daemon.service is active and listens. It exits 1 and names what it found when either is
# false, or when ssh fails.
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: check-atc-daemon-unit.sh <host>" >&2
  exit 2
fi
host="$1"
port="$(jq -er .atc.daemonPort "$(dirname "${BASH_SOURCE[0]}")/../packages/topology/constants.json")"

# the unit's state, then the number of listeners on the port. The last command decides the status,
# so any other than 0 is ssh's
status=0
answer="$(timeout 120 ssh -o BatchMode=yes "$host" "tries=0; until [ -n \"\$(ss -Hltn 'sport = :$port')\" ] || [ \$tries -ge 20 ]; do tries=\$((tries + 1)); sleep 3; done; systemctl is-active atc-daemon.service; ss -Hltn 'sport = :$port' | wc -l")" || status=$?
{
  read -r state || true
  read -r listeners || true
} <<< "$answer"
if [ "$status" != 0 ]; then
  echo "the atc daemon on $host could not be checked (ssh exit $status)" >&2
  exit 1
fi
if [ "${state:-}" != active ]; then
  echo "atc-daemon.service on $host is '${state:-unreadable}', not active" >&2
  exit 1
fi
if [[ ! "${listeners:-}" =~ ^[1-9][0-9]*$ ]]; then
  echo "atc-daemon.service on $host is active but does not listen on port $port" >&2
  exit 1
fi
echo "== atc-daemon is active and listens"
