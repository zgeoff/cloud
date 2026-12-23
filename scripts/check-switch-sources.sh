#!/usr/bin/env bash
# Holds an unattended host switch whose commits change what the host-switch runbook
# (docs/runbooks/host-switches.md) prepares by hand. switch-geoffcloud.sh --unattended runs it
# before the build, in the checkout, with the commit the host runs and the commit to switch to:
#
#   bash scripts/check-switch-sources.sh <running commit> <revision>
#
# It holds when the change:
#
# - moves the imp pin (check-imp-pin.sh), which needs a review of the release notes and a copy of
#   impd's database, which the switch by hand takes;
# - changes the disk layout or the ZFS datasets, which need an Onidel disk snapshot first:
#   nixos/hosts/geoffcloud/disko.nix, nixos/modules/tank-cloud.nix and
#   nixos/modules/imp-dataset-key.nix.
#
# The kernel, the mounts and the access files show only in the built system, so
# switch-geoffcloud.sh holds those by comparing host/read-system-manifest.sh on both systems.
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

# a failing git or jq is a hold, never a no-change
if ! imp_pin="$(bash "$(dirname "${BASH_SOURCE[0]}")/check-imp-pin.sh" "$running" "$revision")"; then
  echo "held: git could not read the imp pins at $running and $revision, so the switch cannot tell whether imp moves" >&2
  exit 3
fi
if [ "$imp_pin" = moved ]; then
  reasons+=("the change moves the imp pin; review the release notes, then switch by hand, which copies impd's database first")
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
