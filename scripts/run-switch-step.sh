#!/usr/bin/env bash
# Runs one step of a switch job and reports how it ended. The step's output is the command's own.
# When the command exits 0 the script exits 0 and writes nothing. Any other status writes
# outcome=failed to $GITHUB_OUTPUT and adds a line to $GITHUB_STEP_SUMMARY that names the runbook
# section to follow, and the script exits with the command's status, so the job fails.
#
#   bash scripts/run-switch-step.sh <command> [<argument>…]
#
# A missing command is a usage error (exit 2), and so is a missing variable. With
# SWITCH_TARGET=geoffcloud-home the line names the home server and its runbook.
set -uo pipefail

# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/switch-target.sh"

if [ "$#" -lt 1 ]; then
  echo "usage: run-switch-step.sh <command> [<argument>…]" >&2
  exit 2
fi
: "${GITHUB_OUTPUT:?}" "${GITHUB_STEP_SUMMARY:?}"

status=0
"$@" || status=$?
if [ "$status" = 0 ]; then
  exit 0
fi

line="The host switch failed (exit $status). Read the step's log: $switch_failure_runbook."
if [ "$switch_target" = geoffcloud-home ]; then
  line="The home server's switch failed (exit $status). Read the step's log: $switch_failure_runbook."
fi
echo "outcome=failed" >> "$GITHUB_OUTPUT"
echo "::error::$line"
echo "$line" >> "$GITHUB_STEP_SUMMARY"
exit "$status"
