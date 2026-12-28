#!/usr/bin/env bash
# Runs one step of the switch-host job and tells the job's alert how it ended. The step's output
# is the command's own. When the command exits 0 the script exits 0 and writes nothing. When it
# exits 3, the status of a held switch (switch-geoffcloud.sh --unattended, check-switch-access.sh),
# it writes outcome=held to $GITHUB_OUTPUT, and any other non-zero status writes outcome=failed. In
# both cases it adds a line to $GITHUB_STEP_SUMMARY that names the runbook section to follow, and
# exits with the command's status, so the job fails before the Pulumi apply, and the alert step
# reads the outcome.
#
#   bash scripts/run-switch-step.sh <command> [<argument>…]
#
# A missing command is a usage error (exit 2), and so is a missing variable. With
# SWITCH_TARGET=geoffcloud-home the line names the home server and its runbook, and no apply, which
# doesn't wait for that server's switch.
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

if [ "$status" = 3 ]; then
  outcome=held
  line="The host switch is held, so the host stays on its last commit and the Pulumi apply is skipped. Switch it by hand: $switch_held_runbook."
  if [ "$switch_target" = geoffcloud-home ]; then
    line="The home server's switch is held, so the server stays on its last commit. Switch it by hand: $switch_held_runbook."
  fi
else
  outcome=failed
  line="The host switch failed (exit $status), and the Pulumi apply is skipped. Read the step's log: $switch_held_runbook."
  if [ "$switch_target" = geoffcloud-home ]; then
    line="The home server's switch failed (exit $status). Read the step's log: $switch_held_runbook."
  fi
fi
echo "outcome=$outcome" >> "$GITHUB_OUTPUT"
echo "::error::$line"
echo "$line" >> "$GITHUB_STEP_SUMMARY"
exit "$status"
