#!/usr/bin/env bash
# The release job's decision, its first step once the job holds the release concurrency group, so no
# other apply moves the deployed/prod tag under it: whether the commit this run tested needs an
# apply at all. It writes apply (true or false) and revision to $GITHUB_OUTPUT, for the job's
# later steps.
#
# The revision is REVISION, the commit the main run tested, and must be on origin/main. A commit
# the tag already holds or descends from, as for a rerun of an old run or a run that waited behind
# a newer commit's apply, needs no apply. Otherwise it needs one when a commit after the tag
# changes a Pulumi input: a path under infra, deploy, provider, sdk or packages/topology. When no
# apply is needed, it says so on stdout and in $GITHUB_STEP_SUMMARY.
#
# With HOST_SWITCH_ENABLED=true, a commit also needs the host switched first when a commit after
# deployed/host touches a host input (scripts/host-inputs.txt), because the apply must never run
# against a host older than the revision it needs, and a host that a held switch left behind keeps
# every later run red until the owner switches it. When deployed/host does not hold the revision
# and that is so, or when the tag is no ancestor of the revision, the run is held: it writes
# apply=false and host_held=true, even for a commit with no Pulumi input, and says so in
# $GITHUB_STEP_SUMMARY. The
# switch-host job's own inert state (no switch identity) leaves HOST_SWITCH_ENABLED unset, and the
# check does not run.
#
# A commit off main and a tag that has left main fail the run with exit 1; a tag git cannot
# resolve, and a history git cannot read, fail it with git's status, so the job never skips an
# apply it cannot decide. A missing
# variable is a usage error (exit 2).
#
#   HOST_SWITCH_ENABLED=<true|false> REVISION=<commit> bash scripts/decide-prod-apply.sh
#
# It also reads GITHUB_OUTPUT and GITHUB_STEP_SUMMARY, and runs in the checkout, with the full
# history and tags.
set -euo pipefail

for name in REVISION GITHUB_OUTPUT GITHUB_STEP_SUMMARY; do
  if [ -z "${!name:-}" ]; then
    echo "decide-prod-apply: set $name" >&2
    exit 2
  fi
done

# shellcheck disable=SC2153 # the workflow step sets REVISION
revision="$REVISION"
git merge-base --is-ancestor "$revision" origin/main || {
  echo "$revision is not on main" >&2
  exit 1
}
deployed="$(git rev-parse --verify 'deployed/prod^{commit}')"
# a revision the tag already holds needs nothing; a tag off the revision's history needs a person,
# because only a person can say which revision is live
if git merge-base --is-ancestor "$revision" "$deployed"; then
  apply=false
  reason="deployed/prod at $deployed already holds every Pulumi input of $revision, so nothing applied."
elif ! git merge-base --is-ancestor "$deployed" "$revision"; then
  echo "decide-prod-apply: deployed/prod at $deployed is not an ancestor of $revision; set the tag by hand at the live revision" >&2
  exit 1
else
  # the inputs of the Pulumi program; a change to anything else, such as the docs, leaves the tag.
  # It asks whether any commit touched them, not whether the trees differ, so a revert after a
  # failed apply, which leaves the tag behind, still applies over what that apply left live.
  # a checked assignment, so a failing git stops the script (set -e) rather than reading as no change
  touched="$(git rev-list --full-history -n 1 "$deployed..$revision" -- infra deploy provider sdk packages/topology)"
  if [ -z "$touched" ]; then
    apply=false
  else
    apply=true
  fi
  reason="No commit after deployed/prod at $deployed up to $revision changes a Pulumi input, so nothing applied."
fi
host_held=false
if [ "${HOST_SWITCH_ENABLED:-}" = true ]; then
  host_recorded="$(git rev-parse --verify 'deployed/host^{commit}')"
  if git merge-base --is-ancestor "$revision" "$host_recorded"; then
    :
  elif ! git merge-base --is-ancestor "$host_recorded" "$revision"; then
    host_held=true
    reason="deployed/host at $host_recorded is not an ancestor of $revision, so the host may run something else; the run is held. Switch the host by hand: docs/runbooks/host-switches.md."
  else
    # a checked assignment, as above
    host_touched="$(bash "$(dirname "${BASH_SOURCE[0]}")/find-host-input-change.sh" "$host_recorded" "$revision")"
    if [ -n "$host_touched" ]; then
      host_held=true
      reason="deployed/host at $host_recorded lacks a host input that $revision changes, so the run is held until the host is switched: docs/runbooks/host-switches.md."
    fi
  fi
  if [ "$host_held" = true ]; then
    apply=false
    echo "::error::$reason"
  fi
fi
{
  echo "apply=$apply"
  echo "revision=$revision"
  echo "host_held=$host_held"
} >> "$GITHUB_OUTPUT"
if [ "$apply" = false ]; then
  echo "$reason" | tee -a "$GITHUB_STEP_SUMMARY"
fi
