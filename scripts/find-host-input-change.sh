#!/usr/bin/env bash
# Prints the newest commit in <from>..<to> that touches a host input, and nothing when none does.
# The host inputs are the lines of scripts/host-inputs.txt, or of scripts/home-inputs.txt with
# SWITCH_TARGET=geoffcloud-home: each pathspec, and each
# "<path> =~ <regex>" line, which a commit touches when it adds or removes a line of <path> that the
# regex matches (git log -G). It asks whether any commit touched them, not whether the trees
# differ, so a change that a later commit reverted still counts: the revert has to reach the host
# too. A git failure fails the script with git's status, so a caller never reads it as no change.
#
#   bash scripts/find-host-input-change.sh <from> <to>
set -euo pipefail

# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/switch-target.sh"

if [ "$#" -ne 2 ]; then
  echo "usage: find-host-input-change.sh <from> <to>" >&2
  exit 2
fi

specs=()
line_paths=()
line_patterns=()
while IFS= read -r line; do
  case "$line" in
    '' | '#'*) ;;
    *' =~ '*)
      line_paths+=("${line%% =~ *}")
      line_patterns+=("${line#* =~ }")
      ;;
    *) specs+=("$line") ;;
  esac
done < "$(dirname "${BASH_SOURCE[0]}")/$switch_inputs"

# each a checked assignment, so a failing git stops the script (set -e)
found=()
newest="$(git rev-list --full-history -n 1 "$1..$2" -- "${specs[@]}")"
if [ -n "$newest" ]; then found+=("$newest"); fi
for index in "${!line_paths[@]}"; do
  # git log diffs no merge for -G unless told to, so a change made only in a merge's resolution
  # would go unseen; the path check above lists such a merge without this, as it is no parent's tree
  newest="$(git log --format=%H --no-patch --full-history --diff-merges=first-parent -n 1 -G "${line_patterns[$index]}" \
    "$1..$2" -- "${line_paths[$index]}")"
  if [ -n "$newest" ]; then found+=("$newest"); fi
done
if [ "${#found[@]}" != 0 ]; then
  git rev-list --no-walk=sorted -n 1 "${found[@]}"
fi
