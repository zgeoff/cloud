#!/usr/bin/env bash
# Reserve the rest of a hugetlb pool that an activation left short. switch-geoffcloud.sh runs it on
# the home server after the activation, and before check-hugetlb-pool.sh:
#
#   bash scripts/top-up-hugetlb-pool.sh <host>
#
# The kernel reserves only the pages it finds free and contiguous. On the home server on
# 2026-12-25 a live change got 18222 of 18432 pages, and compacting memory and setting
# vm.nr_hugepages again got the rest at once. It does both when the host reserved fewer pages than
# its system configures, and nothing otherwise. It exits non-zero only when ssh or the host's
# command fails; check-hugetlb-pool.sh says whether the pool is whole.
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: top-up-hugetlb-pool.sh <host>" >&2
  exit 2
fi
host="$1"

# the reserved count, then the configured one, as check-hugetlb-pool.sh reads them
counts="$(ssh -o BatchMode=yes "$host" \
  "sysctl -n vm.nr_hugepages; sed -n 's/^vm\\.nr_hugepages=//p' /etc/sysctl.d/60-nixos.conf")"
{
  read -r reserved || true
  read -r configured || true
} <<< "$counts"

if [[ ! "${reserved:-}" =~ ^[0-9]+$ || ! "${configured:-}" =~ ^[0-9]+$ ]] || [ "$reserved" -ge "$configured" ]; then
  exit 0
fi
echo "== $host reserved $reserved of $configured hugetlb pages; compacting memory and reserving again"
ssh -o BatchMode=yes "$host" "echo 1 > /proc/sys/vm/compact_memory && sysctl -q -w vm.nr_hugepages=$configured"
