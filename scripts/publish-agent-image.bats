#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for publish-agent-image.sh: it logs docker in with the token on stdin, tags the local agent
# image with the commit, pushes the tag when the registry confirms it missing and records its digest
# in the step summary, skips a published tag, stops on a lookup it cannot read, and refuses a commit
# that is not a full hash. docker is a stand-in that logs its argv to the case's call log and
# answers each lookup from the case's own files, so no case reaches a registry. Each case runs the
# script under `env -i` and compares its whole stdout, stderr, call log and summary.
#
#   bash scripts/run-bats.sh
#   CASE='published' bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/publish-agent-image.sh"
  tree="$BATS_TEST_TMPDIR"
  commit=0123456789abcdef0123456789abcdef01234567
  ref="ghcr.io/zgeoff/cloud-agent-image:$commit"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: a docker stand-in that logs each call to <tree>/calls, reads a login's password
# from stdin, answers `manifest inspect` with the content of <tree>/lookup and its exit code from
# <tree>/lookup-status, and answers `inspect` with a digest
setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp"
  : > "$tree/calls"
  echo 1 > "$tree/lookup-status"
  echo 'manifest unknown' > "$tree/lookup"
  cat > "$tree/bin/docker" << 'EOF'
#!/bin/bash
printf '%s\n' "$*" >> "$STUB_TREE/calls"
case "$1" in
  login) cat > "$STUB_TREE/password"; echo 'Login Succeeded' ;;
  manifest) cat "$STUB_TREE/lookup" >&2; exit "$(cat "$STUB_TREE/lookup-status")" ;;
  push) echo "The push refers to repository [ghcr.io/zgeoff/cloud-agent-image]" ;;
  inspect) echo "ghcr.io/zgeoff/cloud-agent-image@sha256:1111111111111111111111111111111111111111111111111111111111111111" ;;
esac
EOF
  chmod +x "$tree/bin/docker"
}

# run_script <sha>: the script under `env -i` with the case's stand-in
run_script() {
  run --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_TREE="$tree" \
    GH_TOKEN=dummy-token GITHUB_ACTOR=octocat GITHUB_SHA="$1" GITHUB_STEP_SUMMARY="$tree/summary" \
    bash "$script"
}

@test "it pushes the image when the registry lacks its tag" {
  setup_test "$tree"

  run_script "$commit"

  assert_success
  assert_output - << 'EOF'
Login Succeeded
The push refers to repository [ghcr.io/zgeoff/cloud-agent-image]
EOF
  run -0 cmp <(printf '%s' dummy-token) "$tree/password"
  run -0 diff - "$tree/calls" << EOF
login ghcr.io -u octocat --password-stdin
tag cloud/agent-image $ref
manifest inspect $ref
push $ref
inspect --format {{index .RepoDigests 0}} $ref
EOF
  run -0 diff - "$tree/summary" <<< "$ref: ghcr.io/zgeoff/cloud-agent-image@sha256:1111111111111111111111111111111111111111111111111111111111111111"
}

@test "it skips a published tag" {
  setup_test "$tree"
  echo 0 > "$tree/lookup-status"
  echo '{"digest":"sha256:3333"}' > "$tree/lookup"

  run_script "$commit"

  assert_success
  run -0 diff - "$tree/calls" << EOF
login ghcr.io -u octocat --password-stdin
tag cloud/agent-image $ref
manifest inspect $ref
EOF
  run -0 diff - "$tree/summary" <<< "$ref: already published, not replaced"
}

@test "it stops without a push on a lookup it cannot read" {
  setup_test "$tree"
  echo 'dial tcp: lookup ghcr.io: no such host' > "$tree/lookup"

  run_script "$commit"

  assert_failure 1
  assert_stderr "cannot tell whether $ref exists: dial tcp: lookup ghcr.io: no such host"
  refute grep -q '^push' "$tree/calls"
  [ ! -e "$tree/summary" ]
}

@test "it refuses a commit that is not a full hash" {
  setup_test "$tree"

  run_script 0123456

  assert_failure 1
  assert_stderr 'GITHUB_SHA must be a full commit hash: 0123456'
  run -0 diff /dev/null "$tree/calls"
}
