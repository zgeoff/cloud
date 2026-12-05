#!/usr/bin/env bash
# The release job's outcome once the guard has read the plan: it writes outcome=apply or
# outcome=held to $GITHUB_OUTPUT, for the job's later steps and the Discord alert step. A plan the guard
# passes (VERDICT apply) applies. For a held plan, the script prints a notice that names the
# revision to apply by hand, adds the same line to $GITHUB_STEP_SUMMARY and exits 0, so the job
# releases the prod lock and posts the alert before its last step (fail-held-prod-apply.sh) fails
# the run. Any other verdict,
# an empty one included, fails the run (exit 1), so the job never applies a plan the guard did not
# judge. A missing variable is a usage error (exit 2).
#
#   VERDICT=<apply|hold> REVISION=<commit> bash scripts/decide-prod-outcome.sh
#
# It also reads GITHUB_OUTPUT and GITHUB_STEP_SUMMARY.
set -euo pipefail

for name in REVISION GITHUB_OUTPUT GITHUB_STEP_SUMMARY; do
  if [ -z "${!name:-}" ]; then
    echo "decide-prod-outcome: set $name" >&2
    exit 2
  fi
done

case "${VERDICT:-}" in
  apply) outcome=apply ;;
  hold) outcome=held ;;
  *)
    echo "decide-prod-outcome: the guard gave no verdict to act on: '${VERDICT:-}'" >&2
    exit 1
    ;;
esac

echo "outcome=$outcome" >> "$GITHUB_OUTPUT"
if [ "$outcome" = held ]; then
  line="The guard held the apply. To apply this plan, apply revision $REVISION by hand: docs/runbooks/workflows.md#apply-by-hand."
  echo "::notice::$line"
  echo "$line" >> "$GITHUB_STEP_SUMMARY"
fi
