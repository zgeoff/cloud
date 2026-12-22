#!/usr/bin/env bash
# The boxxy image test: it first installs the server install in deploy/boxxy, whose test helpers
# write the deployment the tests put. It then writes the build context with
# scripts/write-boxxy-image-context.sh, builds the image on the base that images/boxxy/versions.env
# pins, under a tag that carries a random per-run id, runs
# scripts/e2e/build-boxxy-image.images.test.ts and the GitHub token stand-in's test with BOXXY_IMAGE and BOXXY_RUN set, and removes the image and the
# context after. With KEEP_IMAGE_AS set
# to a name, it also tags the tested image by that name and keeps that tag, so a later step pushes
# the bytes that the tests ran against. When the build fails it prints the build log and exits 1.
# The main run runs it as `bun run test:boxxy-image`, after `bun install`.
#
#   bash images/boxxy/run-image-tests.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

(cd deploy/boxxy && bun install --frozen-lockfile)

# sets BOXXY_BASE_IMAGE, among the pins
# shellcheck source=/dev/null
source images/boxxy/versions.env
BOXXY_RUN="$(od -An -N4 -tx4 /dev/urandom | tr -d ' ')"
BOXXY_IMAGE="cloud-boxxy:test-$BOXXY_RUN"
export BOXXY_RUN BOXXY_IMAGE
work="$(mktemp -d)"
trap 'docker rmi -f "$BOXXY_IMAGE" > /dev/null 2>&1 || true; rm -rf "$work" || true' EXIT
# shellcheck disable=SC2153 # BOXXY_BASE_IMAGE comes from versions.env
if ! {
  bash scripts/write-boxxy-image-context.sh "$work/context" &&
    docker build -q --build-arg "BASE_IMAGE=$BOXXY_BASE_IMAGE" -t "$BOXXY_IMAGE" "$work/context"
} > "$work/build.log" 2>&1; then
  echo "FAIL the boxxy image did not build"
  sed 's/^/    /' "$work/build.log"
  exit 1
fi
echo "built $BOXXY_IMAGE"
if [ -n "${KEEP_IMAGE_AS:-}" ]; then
  docker tag "$BOXXY_IMAGE" "$KEEP_IMAGE_AS"
fi
bun run test:images scripts/e2e/build-boxxy-image.images.test.ts \
  scripts/src/test-utils/start-stub-github-token-api.images.test.ts
