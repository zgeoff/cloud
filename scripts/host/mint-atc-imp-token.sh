#!/usr/bin/env bash
# Runs as root on geoffcloud. install-atc-gateway-credentials.ts sends this file on ssh's stdin,
# with the argv that runs imp's CLI in imp-host after the directory (scripts/imp-cli.ts names the
# CLI, so this script never does):
#
#   ssh root@geoffcloud bash -s -- <dir> podman exec imp-host <imp's CLI>
#
# It mints impd's token atc-cloud (scope manage, imps harness-*, may grant glm and the secrets of
# the daemon's auth profiles in nixos/hosts/geoffcloud/configuration.nix) straight into
# <dir>/imp-token, mode 0400, in one rename, so the token never leaves the host. A mint that
# prints anything but one line, or fails, leaves no file behind. impz 9.0.0-rc.7
# prints the token alone without --json, which is the form the file holds. The release after it,
# which alone has `create`, names the command `tokens create` and prints the token alone with
# --human.
set -euo pipefail

mint_atc_imp_token() {
  local dir="$1" help=0
  local mint=(token new) output=()
  shift
  if [ "$#" -eq 0 ]; then
    echo "usage: mint-atc-imp-token.sh <dir> <imp CLI argv>..." >&2
    exit 2
  fi
  umask 077
  # global, so the EXIT trap still reads it after a failure inside this function
  temp="$(mktemp "$dir/.imp-token.XXXXXX")"
  trap 'rm -f "$temp"' EXIT
  # podman exec without -i leaves stdin alone, which holds the rest of this script
  "$@" create --help > /dev/null 2> "$temp" || help=$?
  # impz exits 2 for a command it does not know; a status above that is podman's or a signal's
  if [ "$help" -gt 2 ]; then
    cat "$temp" >&2
    exit "$help"
  fi
  if [ "$help" -eq 0 ]; then
    mint=(tokens create)
    output=(--human)
  fi
  "$@" "${mint[@]}" atc-cloud --scope manage --imps 'harness-*' \
    --grantable glm,claude-setup-token,github-imp-agents,linear-imp-agents,op-connect,pepys-telemetry,gh-read,gh-build,codex-chatgpt \
    "${output[@]}" > "$temp"
  test "$(wc -l < "$temp")" -eq 1
  chmod 0400 "$temp"
  mv -T "$temp" "$dir/imp-token"
  trap - EXIT
}

mint_atc_imp_token "$@"
