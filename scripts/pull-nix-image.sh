#!/usr/bin/env bash
# Pulls the Nix image that scripts/nix-image.sh pins, unless Docker already holds it. The scripts
# that run Nix in it call this before their first container, so a pull that Docker Hub answers with
# a 5xx is tried again, where `docker run` would fail on it, as Main's nixos-checks did on
# 2026-12-26 with a 502:
#
#   bash scripts/pull-nix-image.sh
#
# It tries the pull 4 times, waiting 10 s, 30 s and 60 s between them. It prints nothing and exits
# 0 when Docker holds the image, and exits with the last pull's status when no pull succeeds. It
# pulls nothing and exits 1 with docker's error when it cannot ask Docker for the image at all.
set -euo pipefail

if [ "$#" -ne 0 ]; then
  echo "usage: pull-nix-image.sh" >&2
  exit 2
fi
# shellcheck source=scripts/nix-image.sh
source "$(dirname "${BASH_SOURCE[0]}")/nix-image.sh"

# its error alone: a failed inspect also prints an empty line on stdout
if inspected="$(docker image inspect --format '{{.Id}}' "$NIX_IMAGE" 2>&1 > /dev/null)"; then
  exit 0
fi
# any other failure, such as a daemon it cannot reach, no pull would get past
case "$inspected" in
  *"No such image"*) ;;
  *)
    echo "$inspected" >&2
    exit 1
    ;;
esac

attempt=1
for delay in 10 30 60; do
  if docker pull --quiet "$NIX_IMAGE" > /dev/null; then
    exit 0
  fi
  echo "pull-nix-image.sh: pull $attempt of 4 of $NIX_IMAGE failed; trying again in ${delay}s" >&2
  sleep "$delay"
  attempt=$((attempt + 1))
done
docker pull --quiet "$NIX_IMAGE" > /dev/null
