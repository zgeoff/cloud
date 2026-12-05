#!/usr/bin/env bats
# bats file_tags=suite:pepys-image
# Image test for cloud-pepys (images/pepys/Dockerfile), run locally with Docker. It touches no
# cluster and no cloud account.
#
# It reads the image that ships, built from the real context, through its filesystem and its
# config. What this proves: the image runs as the nonroot user, each program is a read-only
# executable that root owns, and every consumer module and consumers.json is readable by that user
# while root owns it and nobody can write it. What it does not prove: that the programs start,
# which `bun run check:pepys-api-binary` covers for the API, and k3s.
#
# images/pepys/run-image-tests.sh writes the real build context, builds the image from it, sets
# PEPYS_IMAGE and PEPYS_RUN, runs this suite, and removes the test tag. With KEEP_IMAGE_AS set it
# keeps the image under that name, and the publish step pushes it.
#
#   bash images/pepys/run-image-tests.sh
#   CASE='modules' bash images/pepys/run-image-tests.sh

# a cold Docker host can take most of the shared 30 seconds to export an image
export BATS_TEST_TIMEOUT=120

setup_file() {
  load '../../scripts/src/test-utils/bats/setup'
  : "${PEPYS_IMAGE:?is unset: run this through images/pepys/run-image-tests.sh}"
  : "${PEPYS_RUN:?is unset: run this through images/pepys/run-image-tests.sh}"
}

setup() {
  load '../../scripts/src/test-utils/bats/setup'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# list_filesystem <image>: one line per entry of the image's filesystem, as `<mode> <owner> <path>`,
# such as `-r-xr-xr-x 0 usr/local/bin/pepys-api`
list_filesystem() {
  local container
  # the image names no command, and `docker create` refuses one without; the command never runs
  container="$(docker create "$1" /nonexistent)"
  docker export "$container" | tar -tvf - | awk '{ split($2, id, "/"); print $1, id[1], $6 }'
  docker rm "$container" > /dev/null
}

@test "it runs as the nonroot user" {
  run -0 docker image inspect --format '{{.Config.User}}' "$PEPYS_IMAGE"

  assert_output nonroot
}

@test "it holds each program as a read only executable that root owns" {
  local program

  list_filesystem "$PEPYS_IMAGE" > "$tree/filesystem"

  for program in pepys-host pepys-ingest pepys-api; do
    run -0 grep -x -- "-r-xr-xr-x 0 usr/local/bin/$program" "$tree/filesystem"
  done
}

@test "it lets the nonroot user read the modules and keeps them read only" {
  list_filesystem "$PEPYS_IMAGE" > "$tree/filesystem"

  # consumers.json and at least one module, each owned by root and readable by everyone
  run -0 grep -E '^-r--r--r-- 0 modules/consumers\.json$' "$tree/filesystem"
  run -0 grep -E '^-r--r--r-- 0 modules/.+\.wasm$' "$tree/filesystem"

  # no entry under modules/ belongs to another user, and none has a write bit
  # shellcheck disable=SC2016 # the dollar signs are awk's fields
  run -0 awk '$3 ~ /^modules\// && $3 != "modules/" && ($2 != 0 || substr($1, 3, 1) == "w" || substr($1, 6, 1) == "w" || substr($1, 9, 1) == "w") { print; bad = 1 } END { exit bad }' "$tree/filesystem"
  refute_output
}
