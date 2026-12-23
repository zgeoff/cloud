#!/usr/bin/env bash
# Holds an unattended host switch whose commits change what the host-switch runbook
# (docs/runbooks/host-switches.md) prepares by hand. switch-geoffcloud.sh --unattended runs it
# before the build, in the checkout, with the commit the host runs and the commit to switch to:
#
#   bash scripts/check-switch-sources.sh <running commit> <revision>
#
# It holds when the change touches the disk layout or the ZFS datasets, which need an Onidel disk
# snapshot first: nixos/hosts/geoffcloud/disko.nix, nixos/modules/tank-cloud.nix and
# nixos/modules/imp-dataset-key.nix.
#
# The kernel, the mounts and the access files show only in the built system, so
# switch-geoffcloud.sh holds those by comparing host/read-system-manifest.sh on both systems.
#
# It exits 0 and prints nothing when none of them changed. It exits 3 and prints "held: <why>" on
# stderr when one did, and when git cannot read a commit it compares. Anything else is a usage error
# (exit 2).
set -euo pipefail

if [ "$#" != 2 ]; then
  echo "usage: check-switch-sources.sh <running commit> <revision>" >&2
  exit 2
fi
running="$1"
revision="$2"

# a failing git is a hold, never a no-change
if ! storage="$(git diff --name-only "$running" "$revision" -- \
  nixos/hosts/geoffcloud/disko.nix nixos/modules/tank-cloud.nix nixos/modules/imp-dataset-key.nix)"; then
  echo "held: git could not diff $running and $revision, so the switch cannot tell whether the disk layout changes" >&2
  exit 3
fi
if [ -n "$storage" ]; then
  echo "held: the change touches the disk layout or the ZFS datasets ($(paste -sd' ' <<< "$storage")); get the owner's approval for a disk snapshot first, then switch by hand" >&2
  exit 3
fi
