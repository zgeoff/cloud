#!/usr/bin/env bash
# The release job's decision, its first step once the job holds the release concurrency group, so no
# other apply moves the deployed/prod tag under it: whether the commit this run tested needs an
# apply at all. It writes apply (true or false), check (true when nixie's doctor runs) and revision
# to $GITHUB_OUTPUT, for the job's later steps.
#
# The revision is REVISION, the commit the main run tested, and must be on origin/main. A commit
# the tag already holds or descends from, as for a rerun of an old run or a run that waited behind
# a newer commit's apply, needs no apply. Otherwise it needs one when a commit after the tag
# changes a Pulumi input: a path that scripts/pulumi-inputs.txt lists, which the host's lag check
# (nixos/modules/prod-behind-main.sh) reads too. When no apply is needed, it says so on stdout and
# in $GITHUB_STEP_SUMMARY.
#
# A commit off main and a tag that has left main fail the run with exit 1; a tag git cannot
# resolve, and a history git cannot read, fail it with git's status, so the job never skips an
# apply it cannot decide. A missing variable is a usage error (exit 2).
#
#   REVISION=<commit> bash scripts/decide-prod-apply.sh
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
if [ "$(git rev-parse --verify "$revision^{commit}")" = "$deployed" ]; then
  # a rerun of the run that moved the tag here finds it at its own revision. The doctor checks the
  # release again, because a cancel after the tag moved can have cut the doctor off
  apply=false
  check=true
  reason="deployed/prod is already at $revision, so nothing applied, and nixie's doctor checks it again."
elif git merge-base --is-ancestor "$revision" "$deployed"; then
  apply=false
  check=false
  reason="deployed/prod at $deployed already holds every Pulumi input of $revision, so nothing applied."
elif ! git merge-base --is-ancestor "$deployed" "$revision"; then
  echo "decide-prod-apply: deployed/prod at $deployed is not an ancestor of $revision; set the tag by hand at the live revision" >&2
  exit 1
else
  # the inputs of the Pulumi program; a change to anything else, such as the docs, leaves the tag.
  # It asks whether any commit touched them, not whether the trees differ, so a revert after a
  # failed apply, which leaves the tag behind, still applies over what that apply left live.
  # a checked assignment, so a failing git stops the script (set -e) rather than reading as no change
  mapfile -t pulumi_inputs < "$(dirname "${BASH_SOURCE[0]}")/pulumi-inputs.txt"
  touched="$(git rev-list --full-history -n 1 "$deployed..$revision" -- "${pulumi_inputs[@]}")"
  if [ -z "$touched" ]; then
    apply=false
  else
    apply=true
  fi
  check="$apply"
  reason="No commit after deployed/prod at $deployed up to $revision changes a Pulumi input, so nothing applied."
fi
{
  echo "apply=$apply"
  echo "check=$check"
  echo "revision=$revision"
} >> "$GITHUB_OUTPUT"
if [ "$apply" = false ]; then
  echo "$reason" | tee -a "$GITHUB_STEP_SUMMARY"
fi
