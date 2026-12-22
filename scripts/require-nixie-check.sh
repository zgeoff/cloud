#!/usr/bin/env bash
# The `deploy-check` job's verdict on the check of nixie that the apply job runs with
# continue-on-error once the apply is done, so a failed check fails this job and not the apply. It
# reads NIXIE_DOCTOR_CHECK, the outcome of the apply job's step `Check nixie with its doctor`.
# Success passes. Any other outcome, an empty one included, prints an error annotation that points
# at the step's log, and exits 1.
#
#   NIXIE_DOCTOR_CHECK=<outcome> bash scripts/require-nixie-check.sh
set -euo pipefail

if [ "${NIXIE_DOCTOR_CHECK:-}" != success ]; then
  echo "::error::nixie's prod doctor ended '${NIXIE_DOCTOR_CHECK:-}'; the apply job's step Check nixie with its doctor logs why"
  exit 1
fi
echo "nixie's prod doctor passed"
