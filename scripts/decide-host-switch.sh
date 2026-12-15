#!/usr/bin/env bash
# The switch-host job's decision, its first step once the job holds the release concurrency group,
# so no other switch or apply moves a tag under it: whether the commit this run tested needs a host
# switch. It writes switch (true or false), revision, recorded and tag to $GITHUB_OUTPUT, for the
# job's later steps.
#
# TS_SWITCH_CLIENT_ID and TS_SWITCH_AUDIENCE are the two halves of the host-switch identity
# (docs/runbooks/prod-apply.md#set-up-the-host-switch-identity), and the tailnet join needs both.
# While either is empty the job is inert: it writes switch=false and enabled=false, says so in
# $GITHUB_STEP_SUMMARY, and reads no git, so an owner who has saved only one half never starts a
# join that fails and holds the release.
#
# The revision is REVISION, the commit the main run tested, and must be on origin/main. A commit the
# deployed/host tag already holds or descends from needs no switch. Otherwise it needs one when a
# commit after the tag touches a host input (scripts/host-inputs.txt). recorded is the commit the
# tag holds, and tag the tag ref's own value: the switch refuses to run over a host that records
# another commit than recorded, and the tag moves only while it still holds tag.
#
# A commit off main fails the run with exit 1, and so does a tag that is no ancestor of the revision,
# as decide-prod-apply.sh does for deployed/prod. A tag git cannot resolve, and a history git cannot
# read, fail it with git's status, so the job never skips a switch it cannot decide. A missing
# variable is a usage error (exit 2).
#
#   TS_SWITCH_CLIENT_ID=<id> TS_SWITCH_AUDIENCE=<audience> REVISION=<commit> \
#     bash scripts/decide-host-switch.sh
#
# It also reads GITHUB_OUTPUT and GITHUB_STEP_SUMMARY, and runs in the checkout, with the full
# history and tags.
set -euo pipefail

for name in REVISION GITHUB_OUTPUT GITHUB_STEP_SUMMARY; do
  if [ -z "${!name:-}" ]; then
    echo "decide-host-switch: set $name" >&2
    exit 2
  fi
done

if [ -z "${TS_SWITCH_CLIENT_ID:-}" ] || [ -z "${TS_SWITCH_AUDIENCE:-}" ]; then
  {
    echo "enabled=false"
    echo "switch=false"
  } >> "$GITHUB_OUTPUT"
  echo "The host-switch identity is not set (TS_SWITCH_CLIENT_ID or TS_SWITCH_AUDIENCE is empty), so the host was not switched. Set it up as docs/runbooks/prod-apply.md#set-up-the-host-switch-identity says." |
    tee -a "$GITHUB_STEP_SUMMARY"
  exit 0
fi

# shellcheck disable=SC2153 # the workflow step sets REVISION
revision="$REVISION"
git merge-base --is-ancestor "$revision" origin/main || {
  echo "$revision is not on main" >&2
  exit 1
}
recorded="$(git rev-parse --verify 'deployed/host^{commit}')"
tag="$(git rev-parse --verify refs/tags/deployed/host)"
if git merge-base --is-ancestor "$revision" "$recorded"; then
  switch=false
  reason="deployed/host at $recorded already holds every host input of $revision, so nothing switched."
elif ! git merge-base --is-ancestor "$recorded" "$revision"; then
  echo "decide-host-switch: deployed/host at $recorded is not an ancestor of $revision; set the tag by hand at the live revision" >&2
  exit 1
else
  # a checked assignment, so a failing git stops the script (set -e) rather than reading as no change
  touched="$(bash "$(dirname "${BASH_SOURCE[0]}")/find-host-input-change.sh" "$recorded" "$revision")"
  if [ -z "$touched" ]; then
    switch=false
  else
    switch=true
  fi
  reason="No commit after deployed/host at $recorded up to $revision changes a host input, so nothing switched."
fi
{
  echo "enabled=true"
  echo "switch=$switch"
  echo "revision=$revision"
  echo "recorded=$recorded"
  echo "tag=$tag"
} >> "$GITHUB_OUTPUT"
if [ "$switch" = false ]; then
  echo "$reason" | tee -a "$GITHUB_STEP_SUMMARY"
fi
