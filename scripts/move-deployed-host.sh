#!/usr/bin/env bash
# Moves the deployed/host tag of the repository to <revision>, once the switch-host job's switch
# passed, only while the tag still holds <held tag value>, the value the job read when it started.
# The push is a compare-and-swap (--force-with-lease on the tag ref): a manual switch that moved the
# tag meanwhile keeps its tag, and the push fails with an alert. The host's own lock already refused
# a stale switch, so a failed lease means the tag moved after the activation, and the owner must
# check which commit the host runs.
#
#   GH_TOKEN=<deploy tag app token> GITHUB_REPOSITORY=<owner/repo> GITHUB_STEP_SUMMARY=<file> \
#     bash scripts/move-deployed-host.sh <revision> <held tag value>
#
# It pushes to $GITHUB_SERVER_URL/$GITHUB_REPOSITORY.git (https://github.com when unset), or to
# REMOTE_URL when that is set. The token goes to git in its environment as an http extraheader,
# never in an argument, so the process list does not hold it, and the log masks it. A move that
# succeeds prints "deployed/host moved to <revision>." and appends the same line to
# $GITHUB_STEP_SUMMARY. A refused or failed push fails with git's exit status and an error that
# names the revision and the lease. A missing or extra argument is a usage error (exit 2).
#
# With SWITCH_TARGET=geoffcloud-home the tag is deployed/home.
set -euo pipefail

# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/switch-target.sh"

if [ "$#" -ne 2 ] || [ -z "$1" ] || [ -z "$2" ]; then
  echo "usage: move-deployed-host.sh <revision> <held tag value>" >&2
  exit 2
fi
revision="$1"
held="$2"
: "${GH_TOKEN:?}" "${GITHUB_REPOSITORY:?}" "${GITHUB_STEP_SUMMARY:?}"
server="${GITHUB_SERVER_URL:-https://github.com}"
url="${REMOTE_URL:-$server/$GITHUB_REPOSITORY.git}"

auth="$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 -w0)"
echo "::add-mask::$auth"
status=0
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="http.$server/.extraheader" GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $auth" \
  git push -q --force-with-lease="refs/tags/$switch_tag:$held" "$url" "$revision:refs/tags/$switch_tag" || status=$?
if [ "$status" != 0 ]; then
  echo "::error::The host runs $revision, but $switch_tag did not move from $held (git exited $status): a newer switch may have moved it. Check the host's running commit and the tag, then move the tag by hand: $switch_runbook."
  exit "$status"
fi
echo "$switch_tag moved to $revision." | tee -a "$GITHUB_STEP_SUMMARY"
