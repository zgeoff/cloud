#!/usr/bin/env bash
# The `deploy-check` job's verdict on the check of nixie that the apply job runs with
# continue-on-error once the apply is done, so a failed check fails this job and not the apply. It
# reads NIXIE_DOCTOR_CHECK, the outcome of the apply job's step `Check nixie with its doctor`, and
# prints a line for it: success passes, and any other outcome, an empty one included, prints an
# error annotation that points at the step's log. It exits 0 when the check passed, else 1.
#
#   NIXIE_DOCTOR_CHECK=<outcome> bash scripts/require-nixie-check.sh
set -euo pipefail

status=0

# require_outcome <what> <step> <outcome>
require_outcome() {
  if [ "$3" = success ]; then
    echo "$1 passed"
  else
    echo "::error::$1 ended '$3'; the apply job's step $2 logs why"
    status=1
  fi
}

require_outcome "nixie's prod doctor" "Check nixie with its doctor" "${NIXIE_DOCTOR_CHECK:-}"
exit "$status"
