#!/usr/bin/env bash
# The deploy job's decision, its first step once the job holds the release concurrency group, so no
# other apply moves the deployed/prod tag under it: whether the commit this run tested needs an
# apply at all. It writes apply (true or false), revision and deployed, the tag's commit, to
# $GITHUB_OUTPUT, for the job's later steps.
#
# The revision is REVISION, the commit the main run tested, and must be on origin/main. A commit
# the tag already holds or descends from, as for a rerun of an old run or a run that waited behind
# a newer commit's apply, needs no apply. Otherwise it needs one when a commit after the tag
# changes a Pulumi input: a path under infra, deploy, provider, sdk or packages/topology, or when
# the run built an image that the stack does not hold (IMAGES_CHANGED=true, from
# scripts/deploy/run-plan-image-deploy.ts). When no apply is needed, it says so on stdout and in
# $GITHUB_STEP_SUMMARY.
#
# A commit off main and a tag that has left main fail the run with exit 1; a tag git cannot
# resolve fails it with git's status, so the job never skips an apply it cannot decide. A missing
# variable is a usage error (exit 2).
#
#   REVISION=<commit> [IMAGES_CHANGED=true] bash scripts/decide-prod-apply.sh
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
  # the inputs of the Pulumi program; a change to anything else, such as the docs, leaves the tag
  if [ "${IMAGES_CHANGED:-false}" != true ] &&
    git diff --quiet "$deployed" "$revision" -- infra deploy provider sdk packages/topology; then
    apply=false
  else
    apply=true
  fi
  reason="No commit after deployed/prod at $deployed up to $revision changes a Pulumi input, and the stack holds every image the run built, so nothing applied."
fi
{
  echo "apply=$apply"
  echo "revision=$revision"
  echo "deployed=$deployed"
} >> "$GITHUB_OUTPUT"
if [ "$apply" = false ]; then
  echo "$reason" | tee -a "$GITHUB_STEP_SUMMARY"
fi
