#!/usr/bin/env bash
# Finds the green Main run that covers <commit>, and prints its URL; it prints nothing when no run
# covers it. A run covers the commit when it is a push or scheduled run of .github/workflows/main.yml
# on main that succeeded, and its commit is <commit> or an ancestor of it with no change between the
# two to an input of the NixOS checks. The inputs are the paths of the nixos-checks entry under
# slow-tests in .github/ci.yml, which `chex ci-plan` reads, and any file under .github/workflows/
# or .github/ci.yml, since a change there runs every slow test.
# A passed push run tested every change since the push run that passed before it, and the daily run
# tests everything, so a green run covers its own commit. A dispatch never counts, because it can
# name other tests. The merge of a pull request has no earlier check to count: the host switch
# waits for the merge's own Main run, or a later one that changes no input.
# The daily run reads it to skip nothing; scripts/switch-geoffcloud.sh uses it to refuse a commit
# that is not covered.
#
# It reads the 100 newest runs, newest first, with gh, which resolves {owner}/{repo} from the
# checkout's remote, and keeps the green ones itself: GitHub's status=success filter can omit a
# run for more than 30 minutes after it ends green. A gh failure fails the script with gh's exit
# and error, so a caller never reads an outage as "not covered" or as "covered". A run whose
# commit the checkout does not have is skipped.
#
#   bash scripts/find-nixos-check-run.sh <commit>
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: find-nixos-check-run.sh <commit>" >&2
  exit 2
fi
commit="$(git rev-parse --verify --quiet "$1^{commit}")" || {
  echo "find-nixos-check-run: $1 is not a commit" >&2
  exit 1
}

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
runs="$(mktemp)"
trap 'rm -f "$runs"' EXIT
gh api -X GET "repos/{owner}/{repo}/actions/workflows/main.yml/runs" \
  -f branch=main -f per_page=100 \
  --jq '.workflow_runs[] | select(.conclusion == "success" and (.event == "push" or .event == "schedule")) | "\(.head_sha) \(.html_url)"' \
  > "$runs"

# the pathspecs of the checks' inputs; the plan comes from the checkout this script lives in
# (read into variables first: a failure inside a process substitution would pass unseen)
plan="$(cd "$here/.." && bun x chex ci-plan --json)"
paths="$(jq -er '.slowTests["nixos-checks"].runWhenChanged[]' <<< "$plan")"
pathspecs=(':(glob).github/workflows/**' ':(glob).github/ci.yml')
while IFS= read -r path; do
  pathspecs+=(":(glob)$path")
done <<< "$paths"

while read -r sha url; do
  git cat-file -e "$sha^{commit}" 2> /dev/null || continue
  # a run on a commit off <commit>'s history never covers it
  git merge-base --is-ancestor "$sha" "$commit" 2> /dev/null || continue
  if git diff --quiet "$sha" "$commit" -- "${pathspecs[@]}"; then
    echo "$url"
    exit 0
  fi
done < "$runs"
