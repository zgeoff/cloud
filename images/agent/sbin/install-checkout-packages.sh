#!/bin/sh
# Claude Code's SessionStart hook on an agent imp, from /etc/claude-code/managed-settings.d. It
# installs the packages that the session's checkout locks, so a hook or a script in the checkout
# imports the version its repo pins. Without node_modules, Bun auto-installs an imported package at
# the newest version, or at the version its cache already holds, and reads neither package.json nor
# bun.lock. A repo's .claude hook, such as the skill gate, would then run another version than on a
# machine whose checkout is installed.
#
# It runs `bun install --frozen-lockfile` in CLAUDE_PROJECT_DIR when that folder holds a bun.lock
# and no node_modules. A checkout with node_modules keeps it, so a session never undoes a dependency
# change in progress.
#
# The hook runs in the background (`"async": true`), so a session starts without waiting for a cold
# install of a large workspace. Claude Code kills a background hook, and every process it started,
# when a print-mode session exits, and stops enforcing the hook's timeout once it runs. So the hook
# starts the install from a subshell that exits at once. That leaves the install outside the hook's
# process tree, in its own session (setsid) with its output in a log file, so it finishes after such
# an exit. It has its own limit: TERM after 600 seconds, and KILL 10 seconds later. Each checkout
# has a lock, so two sessions that start together install it only once. The hook waits for the
# install's status file. A failed or stopped install removes the node_modules it made, so the next
# session installs again instead of keeping half a tree.
#
# Bun's output goes to stderr, because Claude Code reads a SessionStart hook's stdout. A failed
# install prints JSON on stdout whose additionalContext tells the session to run the install itself,
# and Claude Code delivers a background hook's additionalContext on the session's next turn.
# The hook exits 0, because the session can still work without the packages.
set -u

dir=${CLAUDE_PROJECT_DIR:-}
[ -n "$dir" ] && [ -f "$dir/bun.lock" ] || exit 0
[ -e "$dir/node_modules" ] && exit 0

log=$(mktemp "${TMPDIR:-/tmp}/install-checkout-packages.XXXXXX") || exit 0
status="$log.status"
lock="${TMPDIR:-/tmp}/install-checkout-packages.$(printf '%s' "$dir" | sha256sum | cut -c1-16).lock"
# shellcheck disable=SC2016 # the inner script expands its own arguments
(setsid sh -c '
  finish() { echo "$1" > "$2.part"; mv "$2.part" "$2"; exit "$1"; }
  exec 9> "$3"
  # another session already installs this checkout, or has installed it
  flock -n 9 || finish 0 "$2"
  cd "$1" || finish 1 "$2"
  [ -e node_modules ] && finish 0 "$2"
  timeout -k 10 600 bun install --frozen-lockfile && finish 0 "$2"
  rm -rf node_modules
  finish 1 "$2"
' install-checkout-packages "$dir" "$status" "$lock" < /dev/null > "$log" 2>&1 &)

while [ ! -e "$status" ]; do sleep 1; done
cat "$log" >&2
if [ "$(cat "$status")" != 0 ]; then
  jq -cn --arg dir "$dir" '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: "install-checkout-packages: `bun install --frozen-lockfile` failed in \($dir), so its hooks may import other package versions than its bun.lock pins; run the install before you rely on them."}}'
fi
rm -f "$log" "$status"
exit 0
