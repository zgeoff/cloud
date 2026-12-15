#!/usr/bin/env bash
# Prints the newest commit in <from>..<to> that touches a host input, and nothing when none does.
# The host inputs are the pathspecs of scripts/host-inputs.txt. It asks whether any commit touched
# them, not whether the trees differ, so a change that a later commit reverted still counts: the
# revert has to reach the host too. A git failure fails the script with git's status, so a caller
# never reads it as no change.
#
#   bash scripts/find-host-input-change.sh <from> <to>
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: find-host-input-change.sh <from> <to>" >&2
  exit 2
fi

specs=()
while IFS= read -r line; do
  case "$line" in
    '' | '#'*) ;;
    *) specs+=("$line") ;;
  esac
done < "$(dirname "${BASH_SOURCE[0]}")/host-inputs.txt"

git rev-list --full-history -n 1 "$1..$2" -- "${specs[@]}"
