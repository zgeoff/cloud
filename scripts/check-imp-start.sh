#!/usr/bin/env bash
# Check that impd on the host can start an imp. switch-geoffcloud.sh runs it with its other checks,
# because an impd that answers can still fail to boot a guest:
#
#   bash scripts/check-imp-start.sh <host>
#
# It creates an imp on nixie's fetch image, which impd already holds, runs `true` in it and removes
# it. The imp has the memory of nixie's own fetch sandboxes, no network and no backup. It prints
# nothing and exits 0 when all three work. It exits non-zero when one fails, or after 2 minutes. The
# host's shell removes the imp even when the start or the command fails.
set -euo pipefail

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: check-imp-start.sh <host>" >&2
  exit 2
fi
host="$1"

if ! image="$(timeout 20 ssh -o BatchMode=yes "$host" "k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie sandbox-manifest" | jq -er .fetch.name)" ||
  [[ ! "$image" =~ ^nixie-fetch-[0-9a-f]{12}$ ]]; then
  echo "cannot read an image to start an imp on from nixie's sandbox manifest" >&2
  exit 1
fi
if ! timeout 120 ssh -o BatchMode=yes "$host" "podman exec imp-host sh -c 'n=switch-check-\$(date +%s); impz new \$n --image $image --memory 192 --policy none --no-backup > /dev/null && impz exec \$n -- true; s=\$?; impz rm \$n > /dev/null || s=1; exit \$s'"; then
  echo "impd could not start an imp, run a command in it and remove it; look for a switch-check imp left behind with \`impz ls\`" >&2
  exit 1
fi
