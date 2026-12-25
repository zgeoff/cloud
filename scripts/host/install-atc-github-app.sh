#!/usr/bin/env bash
# Runs as root on geoffcloud. install-atc-gateway-credentials.ts sends this file on ssh's stdin,
# followed by one line: the zgeoff-agents App's JSON file, or an empty line when <dir> already
# holds github-app.json:
#
#   ssh root@geoffcloud-ovh bash -s -- <dir> <token-dir>
#
# bash reads its script from a pipe a byte at a time, so the `read` below takes the line after the
# script. The App's key never reaches the host's command line, which Tailscale SSH logs. The file
# lands in <dir>/github-app.json, mode 0400, in one rename, and an existing file stays as it is.
# Then the script runs the atc-github-token unit once and checks that it published a new
# <token-dir>/token, without reading the token, so a rerun after a failed mint mints again.
set -euo pipefail

install_github_app() {
  local dir="$1" token_dir="$2" value before after
  IFS= read -r value
  umask 077
  # check both before the key touches a disk: a missing bind would leave it on the root disk, and
  # a host without the minter can't use it
  if ! mountpoint -q "$dir"; then
    echo "$dir is not a mount point; nothing written" >&2
    exit 1
  fi
  if ! systemctl cat atc-github-token.service > /dev/null 2>&1; then
    echo "the host has no atc-github-token unit yet: switch it to a revision that has one, then rerun" >&2
    exit 1
  fi
  if [ -e "$dir/github-app.json" ]; then
    echo "skip: $dir/github-app.json exists"
  elif [ -z "$value" ]; then
    echo "no App file came on stdin, and $dir/github-app.json is missing" >&2
    exit 1
  else
    # global, so the EXIT trap still reads it after a failure inside this function
    temp="$(mktemp "$dir/.github-app.json.XXXXXX")"
    trap 'rm -f "$temp"' EXIT
    printf '%s\n' "$value" > "$temp"
    chmod 0400 "$temp"
    # -T: a directory in the way fails the move instead of taking the file inside it
    mv -T "$temp" "$dir/github-app.json"
    trap - EXIT
    echo "wrote $dir/github-app.json"
  fi
  unset value

  # the minter renames each new token into place, so a new token has a new inode
  before="$(stat -c %i "$token_dir/token" 2> /dev/null || echo none)"
  if ! systemctl start atc-github-token.service; then
    echo "the mint failed; read journalctl -u atc-github-token.service" >&2
    exit 1
  fi
  if [ "$(systemctl show -P ConditionResult atc-github-token.service)" != yes ]; then
    echo "systemd skipped the mint, since atc-github-token.service sees no App file" >&2
    exit 1
  fi
  after="$(stat -c %i "$token_dir/token" 2> /dev/null || echo none)"
  if [ "$after" = none ] || [ "$after" = "$before" ] || [ ! -s "$token_dir/token" ]; then
    echo "the mint published no new token in $token_dir" >&2
    exit 1
  fi
  echo "ok: atc-github-token published a new token"
}

install_github_app "$@"
