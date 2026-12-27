#!/usr/bin/env bash
# Check that impd on the host can start an imp. switch-geoffcloud.sh runs it with its other checks,
# because an impd that answers can still fail to boot a guest:
#
#   bash scripts/check-imp-start.sh <host>
#
# It creates an imp on nixie's fetch image, which impd already holds, runs `true` in it and removes
# it. The imp boots with the memory of nixie's own fetch sandboxes, no network and no backup. It prints
# nothing and exits 0 when all three work, and exits non-zero when one fails. The shell in imp-host
# removes the imp even when the start or the command fails or hangs: it ends each after 30 s, since
# the 2 minutes here end only the ssh connection.
#
# With SWITCH_TARGET=geoffcloud-home the host has no nixie, so the imp is on the `agent` image,
# which the server builds itself, with 512 MiB.
#
# The switch runs this against the impz of the old release and then of the new one. A later impz has
# `create` and `remove` in place of `new` and `rm`, and the help of `create` tells them apart. Only
# that impz gets `--max-memory`, which makes the imp elastic.
set -euo pipefail

# shellcheck source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/switch-target.sh"

if [[ -z "${1:-}" || ("$#" != 1 && ("$#" != 2 || "${2:-}" != --agent && "${2:-}" != --v2)) ]]; then
  echo "usage: check-imp-start.sh <host> [--agent|--v2]" >&2
  exit 2
fi
host="$1"

# The stopped release has no pod to serve its sandbox manifest.
if [[ "$switch_target" == geoffcloud-home || "${2:-}" == --agent ]]; then
  image=agent
  memory=512
elif [[ "${2:-}" == --v2 ]]; then
  memory=512
  # Match the name that v2 derives from modelGuestImage in its sandbox manifest.
  if ! image="$(timeout 20 ssh -o BatchMode=yes "$host" "k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie sandbox-manifest" |
    jq -ers 'select(length == 1) | .[0].model | strings |
      capture("^oven/bun:[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}@sha256:(?<digest>[a-f0-9]{64})\\z") |
      "nixie-model-guest-" + .digest[0:12]' 2> /dev/null)" ||
    [[ ! "$image" =~ ^nixie-model-guest-[0-9a-f]{12}$ ]]; then
    echo "cannot read the v2 model guest from nixie's sandbox manifest" >&2
    exit 1
  fi
else
  memory=192
  if ! image="$(timeout 20 ssh -o BatchMode=yes "$host" "k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie sandbox-manifest" | jq -er .fetch.name)" ||
    [[ ! "$image" =~ ^nixie-fetch-[0-9a-f]{12}$ ]]; then
    echo "cannot read an image to start an imp on from nixie's sandbox manifest" >&2
    exit 1
  fi
fi
# One 128 MiB slot of growth makes the imp elastic, and impd boots an elastic imp off the huge page
# pool when the pool is full of awake imps; a fixed imp is refused there with RAM_BUDGET_EXCEEDED.
max_memory=$((memory + 128))
start="n=switch-check-\$(date +%s); new=new; rm=rm; grow=; if impz create --help > /dev/null 2>&1; then new=create; rm=remove; grow=\"--max-memory $max_memory\"; fi"
start+="; timeout -k 5 30 impz \$new \$n --image $image --memory $memory \$grow --policy none --no-backup > /dev/null && timeout -k 5 30 impz exec \$n -- true"
start+="; s=\$?; timeout -k 5 30 impz \$rm \$n > /dev/null || s=1; exit \$s"
if ! timeout 120 ssh -o BatchMode=yes "$host" "podman exec imp-host sh -c '$start'"; then
  echo "impd could not start an imp, run a command in it and remove it; look for a switch-check imp left behind in impz's list" >&2
  exit 1
fi
