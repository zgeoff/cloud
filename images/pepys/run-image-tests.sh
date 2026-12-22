#!/usr/bin/env bash
# The pepys image test: it writes the real build context with scripts/write-pepys-image-context.sh,
# builds images/pepys/Dockerfile from it on the pinned distroless base under a tag that carries a
# random per-run id, runs scripts/e2e/build-pepys-image.images.test.ts with PEPYS_IMAGE and
# PEPYS_RUN set, and removes the image and the context after. With KEEP_IMAGE_AS set to a name, it
# also tags the tested image by that name and keeps that tag, so a later step pushes the bytes that
# the tests ran against. When the build fails it prints the build log and exits 1.
#
# The context needs `bun install --frozen-lockfile` in deploy/pepys, zig and wasm-tools on PATH, and
# GH_TOKEN, because `pepys build` compiles each consumer and the host binary comes from the pinned
# release.
#
#   bash images/pepys/run-image-tests.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

# sets BASE_IMAGE, among the pins
# shellcheck source=/dev/null
source images/atc-gateway/versions.env
PEPYS_RUN="$(od -An -N4 -tx4 /dev/urandom | tr -d ' ')"
PEPYS_IMAGE="cloud-pepys:test-$PEPYS_RUN"
export PEPYS_RUN PEPYS_IMAGE
work="$(mktemp -d)"
trap 'docker rmi -f "$PEPYS_IMAGE" > /dev/null 2>&1 || true; rm -rf "$work" || true' EXIT
# shellcheck disable=SC2153 # BASE_IMAGE comes from versions.env
if ! {
  bash scripts/write-pepys-image-context.sh "$work/context" &&
    docker build -q --build-arg "BASE_IMAGE=$BASE_IMAGE" -t "$PEPYS_IMAGE" "$work/context"
} > "$work/build.log" 2>&1; then
  echo "FAIL the pepys image did not build"
  sed 's/^/    /' "$work/build.log"
  exit 1
fi
echo "built $PEPYS_IMAGE"
if [ -n "${KEEP_IMAGE_AS:-}" ]; then
  docker tag "$PEPYS_IMAGE" "$KEEP_IMAGE_AS"
fi
bun run test:images scripts/e2e/build-pepys-image.images.test.ts
