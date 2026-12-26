#!/usr/bin/env bash
# Check that nixie on the host reports every part of /health/ready ready. switch-geoffcloud.sh runs
# it last, so a switch that leaves nixie unable to start fails, as a switch to an impd that nixie's
# imp client refuses would, with every rollout check before it passed:
#
#   bash scripts/check-nixie-ready.sh <host> [--v2]
#
# In v2 mode require a successful command and a ready status. The part checks below describe v1.
# It runs nixie's documented `nixie health` command in nixie-0 through kubectl exec over ssh, as
# docs/runbooks/nixie.md does by hand. The command prints the server's readiness report either way
# and exits 0 only on the status ready, so the check reads the report, not the exit code: the
# status degraded, while a dependency part such as impd fails, exits 1 too. nixie retries its
# start and impd restarts with the switch, so it tries 30 times, each try ended after 20 s, with a
# 10 s pause after each try that is not ready, then fails (exit 1) and names each readiness or
# dependency part that is not ready with nixie's reason, or the last error when no report came
# back. It prints the ready parts when it passes, then each advisory part that is not ready, such
# as conversation_turns while
# nixie's turns keep failing. An advisory part never fails the check, because nixie answers with
# it failing; the NixieTurnsFailing alert (infra/observability/build-alert-rules.ts) watches it.
set -euo pipefail

if [[ $# != 1 && ($# != 2 || "$2" != --v2) ]]; then
  echo "usage: check-nixie-ready.sh <host> [--v2]" >&2
  exit 2
fi
host="$1"
mode="${2:-}"
tries=30
err="$(mktemp)"
trap 'rm -f "$err"' EXIT

# read_report: prints what nixie health printed, its report when one came back, and leaves the
# try's errors in $err. A try that hangs, such as a stalled ssh or exec stream, ends after 20 s, or
# 25 s for one that ignores TERM, so the 30 tries stay bounded, and it fails, whatever it printed
# first.
read_report() {
  local status=0
  timeout -k 5 20 ssh -o BatchMode=yes "$host" "k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health" 2> "$err" ||
    status=$?
  # 124 when the TERM at 20 s ends the try, 137 when the KILL 5 s later must
  if [ "$status" = 124 ] || [ "$status" = 137 ]; then
    echo "the try took longer than 20 s" >> "$err"
    return 1
  fi
  if [[ "$mode" == --v2 ]]; then return "$status"; fi
}

problem=""
for try in $(seq 1 "$tries"); do
  if [[ "$mode" == --v2 ]]; then
    # The endpoint may return status alone. Detailed CLI reports can include advisory
    # failures. Require both a ready status and a successful CLI exit.
    if report="$(read_report)" && jq -es '
      length == 1 and (.[0] | .status == "ready" and
        ((has("parts") | not) or (.parts | type == "array" and length > 0 and
          all(.[]; (.part | type == "string" and length > 0) and
            (.isReady == true or (.isReady == false and (.reason | type == "string")))))))
    ' <<< "$report" > /dev/null 2>&1; then
      echo "== nixie v2 ready"
      exit 0
    fi
    problem="nixie v2 did not report ready"
  elif report="$(read_report)" && jq -e '.parts | type == "object"' <<< "$report" > /dev/null 2>&1; then
    if jq -e '.status == "ready" and ([.parts[], (.dependencies // {})[] | .isReady == true] | all)' <<< "$report" > /dev/null; then
      echo "== nixie ready: $(jq -r '.parts + (.dependencies // {}) | keys_unsorted | join(", ")' <<< "$report")"
      jq -r '(.advisory // {}) | to_entries[] | select(.value.isReady != true)
        | "== nixie advisory not ready: \(.key): \(.value.reason // "not ready")"' <<< "$report"
      exit 0
    fi
    problem="$(jq -r '[.parts + (.dependencies // {}) | to_entries[] | select(.value.isReady != true)
      | "\(.key): \(.value.reason // "not ready")"] | join("; ")' <<< "$report")"
    if [ -z "$problem" ]; then problem="status $(jq -c .status <<< "$report")"; fi
  else
    detail="$(tail -n 1 "$err")"
    if [ -z "$detail" ]; then detail="$(tail -n 1 <<< "$report")"; fi
    problem="no report from nixie-0: $detail"
  fi
  if [ "$try" -lt "$tries" ]; then sleep 10; fi
done
echo "nixie is not ready after $tries tries: $problem" >&2
exit 1
