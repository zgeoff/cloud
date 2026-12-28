#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
  echo "usage: check-nixie-ready.sh <host>" >&2
  exit 2
fi
host="$1"
tries=30

for try in $(seq 1 "$tries"); do
  if report="$(timeout -k 5 20 ssh -o BatchMode=yes "$host" "k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health" 2> /dev/null)" && jq -es '
    length == 1 and (.[0] | .status == "ready" and
      ((has("parts") | not) or (.parts | type == "array" and length > 0 and
        all(.[]; (.part | type == "string" and length > 0) and
          (.isReady == true or (.isReady == false and (.reason | type == "string")))))))
  ' <<< "$report" > /dev/null 2>&1; then
    echo "== nixie v2 ready"
    exit 0
  fi
  if [ "$try" -lt "$tries" ]; then sleep 10; fi
done
echo "nixie is not ready after $tries tries: nixie v2 did not report ready" >&2
exit 1
