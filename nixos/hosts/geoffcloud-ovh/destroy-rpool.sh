#!/usr/bin/env bash
# Destroys rpool, the system's pool on the OVH server, so a reinstall starts it empty. It runs in
# the installer, over SSH's stdin (docs/runbooks/ovh-server.md), before disko formats and mounts
# disko.nix. It names no other pool, so tank stays as it is. With no rpool it does nothing.
set -euo pipefail

if ! zpool list rpool > /dev/null 2>&1; then
  if ! zpool import 2> /dev/null | grep -E '^ *pool: rpool$' > /dev/null; then
    echo "destroy-rpool: no rpool here"
    exit 0
  fi
  # -N mounts nothing; -f, because another system imported it last
  zpool import -f -N rpool
fi
zpool destroy rpool
echo "destroy-rpool: destroyed rpool"
