# shellcheck shell=bash
# with_fixture_images <command...>: builds the atc-gateway image from the pinned, checked
# release (scripts/download-atc-release.ts) and the backup image from the pinned restic base,
# pulling each base through scripts/pull-image.sh, as the fixture suites need them, under tags
# that carry a random per-run id. It then runs the command with FIXTURE_RUN (that id),
# FIXTURE_GATEWAY_IMAGE and FIXTURE_BACKUP_IMAGE in its environment, removes both images, and
# returns the command's exit status. When a pull or a build fails it prints "FAIL the images did
# not build …" and the build log indented to stdout, runs nothing, and returns 1. With
# KEEP_FIXTURE_IMAGES_TO set to a file, it also saves both images there under the names
# cloud/atc-gateway-image and cloud/atc-gateway-backup-image, before it runs the command, so a job
# ships the bytes that the command went on to test. The release fetch runs gh with GH_TELEMETRY=0,
# DO_NOT_TRACK=1 and GH_NO_UPDATE_NOTIFIER=1, so a test build sends gh's telemetry and update check
# nowhere; only the pinned release download and the pulls of the pinned bases leave the machine.
#
# Run as a script, it calls with_fixture_images with its arguments, so the Docker test
# files share one build:
#
#   bash scripts/src/test-utils/shell/with-fixture-images.sh bun run test:images <files>
with_fixture_images() (
  set -euo pipefail
  local repo work status=0
  repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
  # sets BASE_IMAGE and RESTIC_IMAGE, among the pins
  # shellcheck source=/dev/null
  source "$repo/images/atc-gateway/versions.env"
  FIXTURE_RUN="$(od -An -N4 -tx4 /dev/urandom | tr -d ' ')"
  FIXTURE_GATEWAY_IMAGE="atc-gateway:fixture-$FIXTURE_RUN"
  FIXTURE_BACKUP_IMAGE="atc-gateway-backup:fixture-$FIXTURE_RUN"
  export FIXTURE_RUN FIXTURE_GATEWAY_IMAGE FIXTURE_BACKUP_IMAGE
  work="$(mktemp -d)"
  trap 'docker rmi -f "$FIXTURE_GATEWAY_IMAGE" "$FIXTURE_BACKUP_IMAGE" cloud/atc-gateway-image cloud/atc-gateway-backup-image > /dev/null 2>&1 || true; rm -rf "$work" || true' EXIT
  # each base is pulled before its build, so a pull that the registry fails is tried again, where
  # the build would fail on it, as Main's test-atc-gateway-fixture did on 2026-12-27
  # shellcheck disable=SC2153 # BASE_IMAGE and RESTIC_IMAGE come from versions.env
  if ! {
    GH_TELEMETRY=0 DO_NOT_TRACK=1 GH_NO_UPDATE_NOTIFIER=1 bun "$repo/scripts/download-atc-release.ts" "$work/context" &&
      cp "$repo/images/atc-gateway/Dockerfile" "$work/context/" &&
      gateway_port="$(jq -er .atc.gatewayPort "$repo/packages/topology/constants.json")" &&
      bash "$repo/scripts/pull-image.sh" -i "$BASE_IMAGE" &&
      bash "$repo/scripts/pull-image.sh" -i "$RESTIC_IMAGE" &&
      docker build -q --build-arg "BASE_IMAGE=$BASE_IMAGE" --build-arg "GATEWAY_PORT=$gateway_port" \
        -t "$FIXTURE_GATEWAY_IMAGE" "$work/context" &&
      docker build -q --build-arg "RESTIC_IMAGE=$RESTIC_IMAGE" -t "$FIXTURE_BACKUP_IMAGE" \
        "$repo/images/atc-gateway/backup"
  } > "$work/build.log" 2>&1; then
    echo "FAIL the images did not build from the pinned, checked binary and pinned bases"
    sed 's/^/    /' "$work/build.log"
    return 1
  fi
  echo "built $FIXTURE_GATEWAY_IMAGE and $FIXTURE_BACKUP_IMAGE"
  if [ -n "${KEEP_FIXTURE_IMAGES_TO:-}" ]; then
    docker tag "$FIXTURE_GATEWAY_IMAGE" cloud/atc-gateway-image
    docker tag "$FIXTURE_BACKUP_IMAGE" cloud/atc-gateway-backup-image
    docker save -o "$KEEP_FIXTURE_IMAGES_TO" cloud/atc-gateway-image cloud/atc-gateway-backup-image
  fi
  "$@" || status=$?
  return "$status"
)

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  with_fixture_images "$@"
fi
