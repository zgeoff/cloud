#!/usr/bin/env bash
# The switch-host job's decision, its first step once the job holds the release concurrency group,
# so no other switch or apply moves a tag under it: whether the commit this run tested needs a host
# switch. It writes switch (true or false), revision, recorded and tag to $GITHUB_OUTPUT, for the
# job's later steps.
#
# The revision is REVISION, the commit the main run tested, and must be on origin/main. A commit the
# deployed/host tag already holds or descends from needs no switch. Otherwise it needs one when a
# commit after the tag touches a host input (scripts/host-inputs.txt). recorded is the commit the
# tag holds, and tag the tag ref's own value: the switch refuses to run over a host that records
# another commit than recorded, and the tag moves only while it still holds tag.
#
# With SWITCH_TARGET=geoffcloud-home the tag is deployed/home, and the host inputs are
# scripts/home-inputs.txt. With no such tag the home server's switch is off: it writes only
# switch=false and revision, says so in the summary and exits 0. The owner makes the tag once the
# server lets the job in (docs/runbooks/home-server.md). A missing deployed/host fails the run.
#
# A commit off main fails the run with exit 1, and so does a tag that is no ancestor of the revision,
# as decide-prod-apply.sh does for deployed/prod. A tag git cannot resolve, and a history git cannot
# read, fail it with git's status, so the job never skips a switch it cannot decide. A missing
# variable is a usage error (exit 2).
#
#   REVISION=<commit> bash scripts/decide-host-switch.sh
#
# It also reads GITHUB_OUTPUT and GITHUB_STEP_SUMMARY, and runs in the checkout, with the full
# history and tags.
set -euo pipefail

# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/switch-target.sh"

for name in REVISION GITHUB_OUTPUT GITHUB_STEP_SUMMARY; do
  if [ -z "${!name:-}" ]; then
    echo "decide-host-switch: set $name" >&2
    exit 2
  fi
done

# shellcheck disable=SC2153 # the workflow step sets REVISION
revision="$REVISION"
git merge-base --is-ancestor "$revision" origin/main || {
  echo "$revision is not on main" >&2
  exit 1
}
if [ "$switch_target" = geoffcloud-home ]; then
  found=0
  git show-ref --verify --quiet "refs/tags/$switch_tag" || found=$?
  # show-ref exits 1 when the ref does not exist, and with another status when it cannot say
  if [ "$found" = 1 ]; then
    {
      echo "switch=false"
      echo "revision=$revision"
    } >> "$GITHUB_OUTPUT"
    echo "There is no $switch_tag tag, so the home server's switch is off: nothing switched. $switch_runbook says how to turn it on." | tee -a "$GITHUB_STEP_SUMMARY"
    exit 0
  elif [ "$found" != 0 ]; then
    exit "$found"
  fi
fi
recorded="$(git rev-parse --verify "$switch_tag^{commit}")"
tag="$(git rev-parse --verify "refs/tags/$switch_tag")"
if git merge-base --is-ancestor "$revision" "$recorded"; then
  switch=false
  reason="$switch_tag at $recorded already holds every host input of $revision, so nothing switched."
elif ! git merge-base --is-ancestor "$recorded" "$revision"; then
  echo "decide-host-switch: $switch_tag at $recorded is not an ancestor of $revision; set the tag by hand at the live revision" >&2
  exit 1
else
  # a checked assignment, so a failing git stops the script (set -e) rather than reading as no change
  touched="$(bash "$(dirname "${BASH_SOURCE[0]}")/find-host-input-change.sh" "$recorded" "$revision")"
  if [ -z "$touched" ]; then
    switch=false
  else
    switch=true
  fi
  reason="No commit after $switch_tag at $recorded up to $revision changes a host input, so nothing switched."
fi
{
  echo "switch=$switch"
  echo "revision=$revision"
  echo "recorded=$recorded"
  echo "tag=$tag"
} >> "$GITHUB_OUTPUT"
if [ "$switch" = false ]; then
  echo "$reason" | tee -a "$GITHUB_STEP_SUMMARY"
fi
