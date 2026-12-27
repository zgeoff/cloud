#!/usr/bin/env bash
# Wait until impd on the host answers. switch-geoffcloud.sh runs it on both hosts after an
# activation and before the checks, because impd takes a while to answer after imp-host restarts:
# about 30 s on the home server, and a few seconds on geoffcloud, where nixie can report ready first:
#
#   bash scripts/wait-for-impd.sh <host>
#
# It asks `impz info` in imp-host over ssh until it answers, for up to 3 minutes, or for
# IMPD_WAIT_SECONDS. It prints nothing and exits 0 when impd answers, and exits 1 when the time
# runs out. It always tries once.
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: wait-for-impd.sh <host>" >&2
  exit 2
fi
host="$1"
limit="${IMPD_WAIT_SECONDS:-180}"

deadline=$((SECONDS + limit))
while true; do
  # a try takes no longer than the time left; only the first one can find none left
  try=$((deadline - SECONDS))
  if [ "$try" -le 0 ] || [ "$try" -gt 20 ]; then try=20; fi
  if timeout -k 5 "$try" ssh -o BatchMode=yes "$host" "podman exec imp-host impz info > /dev/null"; then
    exit 0
  fi
  # no pause that would leave no time for another try
  if [ "$((SECONDS + 5))" -ge "$deadline" ]; then
    echo "impd did not answer within $limit s" >&2
    exit 1
  fi
  sleep 5
done
