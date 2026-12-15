#!/usr/bin/env bash
# Holds an unattended host switch whose new system changes boot or access to the host. It compares
# the manifests that host/read-system-manifest.sh printed for the running system and the new one:
#
#   bash scripts/compare-system-manifests.sh <running manifest> <new manifest>
#
# A manifest holds one "<key> <value>" line per fact: the kernel, the initrd, the kernel
# parameters, the huge page pool, and a hash of each file that decides access (the sshd and
# Tailscale configuration and units, and the nftables rules). A new kernel, initrd or parameter set
# needs a reboot or a snapshot, a changed pool needs a guest stop plan, and a changed access file
# can lock the owner out, even when no unit restarts, because nftables reloads its rules in place.
#
# It exits 0 and prints nothing when the two manifests are the same. It exits 3 and prints
# "held: <why>" with each differing line on stderr when they differ, and when it cannot compare:
# a missing or empty manifest, or one that lacks the sshd, tailscaled or nftables unit, which a
# manifest of this host always holds. Anything else is a usage error (exit 2).
set -euo pipefail

if [ "$#" != 2 ]; then
  echo "usage: compare-system-manifests.sh <running manifest> <new manifest>" >&2
  exit 2
fi

required=(
  'unit sshd.service'
  'unit tailscaled.service'
  'unit nftables.service'
  kernel
  initrd
  kernel-params
)

for file in "$1" "$2"; do
  if [ ! -s "$file" ]; then
    echo "held: $file holds no manifest, so the switch cannot compare the systems" >&2
    exit 3
  fi
  for key in "${required[@]}"; do
    if ! grep -q "^$key " "$file"; then
      echo "held: $file has no \"$key\" line, so the switch cannot compare the systems" >&2
      exit 3
    fi
  done
done

if ! changes="$(diff <(LC_ALL=C sort "$1") <(LC_ALL=C sort "$2"))"; then
  {
    echo "held: the new system changes boot or access to the host (< running, > new):"
    printf '%s\n' "$changes" | grep -E '^[<>]' | sed 's/^/  /'
  } >&2
  exit 3
fi
