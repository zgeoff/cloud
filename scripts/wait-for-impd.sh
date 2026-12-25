#!/usr/bin/env bash
# Wait until impd on the host answers. switch-geoffcloud.sh runs it on the home server after an
# activation and before the checks, because impd there takes about 30 s to answer after a restart:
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
until timeout -k 5 20 ssh -o BatchMode=yes "$host" "podman exec imp-host impz info > /dev/null"; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "impd did not answer within $limit s" >&2
    exit 1
  fi
  sleep 5
done
