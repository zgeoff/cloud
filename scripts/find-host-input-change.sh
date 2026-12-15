#!/usr/bin/env bash
# Prints the newest commit in <from>..<to> that touches a host input, and nothing when none does.
# The host inputs are the lines of scripts/host-inputs.txt: each pathspec, and each
# "<path> =~ <regex>" line, which a commit touches when it adds or removes a line of <path> that the
# regex matches (git log -G). It asks whether any commit touched them, not whether the trees
# differ, so a change that a later commit reverted still counts: the revert has to reach the host
# too. A git failure fails the script with git's status, so a caller never reads it as no change.
#
#   bash scripts/find-host-input-change.sh <from> <to>
set -euo pipefail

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
done < "$(dirname "${BASH_SOURCE[0]}")/host-inputs.txt"

# each a checked assignment, so a failing git stops the script (set -e)
found=()
newest="$(git rev-list --full-history -n 1 "$1..$2" -- "${specs[@]}")"
if [ -n "$newest" ]; then found+=("$newest"); fi
for index in "${!line_paths[@]}"; do
  newest="$(git log --format=%H --full-history -n 1 -G "${line_patterns[$index]}" "$1..$2" -- "${line_paths[$index]}")"
  if [ -n "$newest" ]; then found+=("$newest"); fi
done
if [ "${#found[@]}" != 0 ]; then
  git rev-list --no-walk=sorted -n 1 "${found[@]}"
fi
