#!/usr/bin/env bash
# Holds an unattended host switch whose commits change what the host-switch runbook
# (docs/runbooks/host-switches.md) prepares by hand. switch-geoffcloud.sh --unattended runs it
# before the build, in the checkout, with the commit the host runs and the commit to switch to:
#
#   bash scripts/check-switch-sources.sh <running commit> <revision>
#
# It holds when the change:
#
# - moves the imp pin, which needs copy-impd-db.sh and a review of the release notes: the imp input
#   in nixos/flake.nix and nixos/flake.lock, and the imp-host and imp-base image pins in
#   nixos/hosts/geoffcloud/configuration.nix;
# - changes the disk layout or the ZFS datasets, which need an Onidel disk snapshot first:
#   nixos/hosts/geoffcloud/disko.nix, nixos/modules/tank-cloud.nix and
#   nixos/modules/imp-dataset-key.nix.
#
# The huge page pool, which needs a guest stop plan, and the kernel and the access files, which need
# a snapshot, show only in the built system, so compare-system-manifests.sh holds those.
#
# It exits 0 and prints nothing when none of them changed. It exits 3 and prints "held: <why>" on
# stderr for each that did, and when git cannot read a commit it compares. Anything else is a usage
# error (exit 2).
set -euo pipefail

if [ "$#" != 2 ]; then
  echo "usage: check-switch-sources.sh <running commit> <revision>" >&2
  exit 2
fi
running="$1"
revision="$2"
reasons=()

# a file's lines that match <pattern> at <commit>, or the git failure
read_lines() {
  local commit="$1" file="$2" pattern="$3" text
  text="$(git show "$commit:$file")" || return
  grep -E "$pattern" <<< "$text" || true
}

read_imp_lock() {
  git show "$1:nixos/flake.lock" | jq -c '.nodes.imp.locked'
}

# a failing git or jq is a hold, never a no-change
if ! before="$(read_lines "$running" nixos/flake.nix 'github:zgeoff/impz/')" ||
  ! after="$(read_lines "$revision" nixos/flake.nix 'github:zgeoff/impz/')" ||
  ! lock_before="$(read_imp_lock "$running")" ||
  ! lock_after="$(read_imp_lock "$revision")" ||
  ! pins_before="$(read_lines "$running" nixos/hosts/geoffcloud/configuration.nix 'ghcr\.io/zgeoff/imp-(host|base):')" ||
  ! pins_after="$(read_lines "$revision" nixos/hosts/geoffcloud/configuration.nix 'ghcr\.io/zgeoff/imp-(host|base):')"; then
  echo "held: git could not read the imp pins at $running and $revision, so the switch cannot tell whether imp moves" >&2
  exit 3
fi
if [ "$before" != "$after" ] || [ "$lock_before" != "$lock_after" ] || [ "$pins_before" != "$pins_after" ]; then
  reasons+=("the change moves the imp pin; copy impd's database first with scripts/copy-impd-db.sh, then switch by hand")
fi

if ! storage="$(git diff --name-only "$running" "$revision" -- \
  nixos/hosts/geoffcloud/disko.nix nixos/modules/tank-cloud.nix nixos/modules/imp-dataset-key.nix)"; then
  echo "held: git could not diff $running and $revision, so the switch cannot tell whether the disk layout changes" >&2
  exit 3
fi
if [ -n "$storage" ]; then
  reasons+=("the change touches the disk layout or the ZFS datasets ($(paste -sd' ' <<< "$storage")); get the owner's approval for a disk snapshot first, then switch by hand")
fi

if [ "${#reasons[@]}" != 0 ]; then
  printf 'held: %s\n' "${reasons[@]}" >&2
  exit 3
fi
