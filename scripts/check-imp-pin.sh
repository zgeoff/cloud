#!/usr/bin/env bash
# Says whether the commits between two switches move the imp pin, so that the new impd can migrate
# its database past what the running one opens. switch-geoffcloud.sh runs it in the checkout:
#
#   bash scripts/check-imp-pin.sh <running commit> <revision>
#
# The pin is the imp input in nixos/flake.nix and nixos/flake.lock, and the imp-host and imp-base
# image pins in nixos/hosts/geoffcloud/configuration.nix. The home server takes geoffcloud's image
# pin (nixos/flake.nix), so the pin is the same for both values of SWITCH_TARGET.
#
# It prints "same" or "moved" and exits 0. It exits 1 when git or jq cannot read a pin at either
# commit, and 2 on a usage error.
set -euo pipefail

# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/switch-target.sh"

if [ "$#" != 2 ]; then
  echo "usage: check-imp-pin.sh <running commit> <revision>" >&2
  exit 2
fi

# a file's lines that match <pattern> at <commit>, or the git failure
read_lines() {
  local commit="$1" file="$2" pattern="$3" text
  text="$(git show "$commit:$file")" || return
  grep -E "$pattern" <<< "$text" || true
}

read_pins() {
  read_lines "$1" nixos/flake.nix 'github:zgeoff/impz/' || return
  git show "$1:nixos/flake.lock" | jq -ce '.nodes.imp.locked' || return
  read_lines "$1" nixos/hosts/geoffcloud/configuration.nix 'ghcr\.io/zgeoff/imp-(host|base):' || return
}

before="$(read_pins "$1")" || exit 1
after="$(read_pins "$2")" || exit 1
if [ "$before" = "$after" ]; then echo same; else echo moved; fi
