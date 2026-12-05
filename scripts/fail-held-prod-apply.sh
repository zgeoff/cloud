#!/usr/bin/env bash
# The release job's last step: it fails a held run, so its commit shows a red X and the run shows
# among the failed runs while prod is behind main. It runs after the job released the prod lock and
# posted the Discord alert. With OUTCOME held it prints an error that names the held revision and
# the runbook section to follow, and exits 1. With OUTCOME apply it prints nothing and exits 0. Any
# other OUTCOME, an empty one included, and a missing REVISION are usage errors (exit 2).
#
#   OUTCOME=<apply|held> REVISION=<commit> bash scripts/fail-held-prod-apply.sh
set -euo pipefail

if [ -z "${REVISION:-}" ]; then
  echo "fail-held-prod-apply: set REVISION" >&2
  exit 2
fi

case "${OUTCOME:-}" in
  apply) exit 0 ;;
  held)
    echo "::error::The guard held the apply of revision $REVISION, so prod is behind main. Answer the held run as docs/runbooks/prod-apply.md#answer-a-held-run says."
    exit 1
    ;;
  *)
    echo "fail-held-prod-apply: OUTCOME is '${OUTCOME:-}', not apply or held" >&2
    exit 2
    ;;
esac
