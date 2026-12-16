#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for move-deployed-host.sh: against a real local bare origin that REMOTE_URL names, with the
# deployed/host tag set by each case, it moves the tag to the revision while the tag still holds the
# value the switch job read, prints the moved line and appends it to the step summary. It refuses a
# move when a newer switch moved the tag meanwhile, leaves that tag as it was, and fails with git's
# status and an error that names the revision. A missing or empty argument or variable fails before
# git runs. Each case runs the script under `env -i` with git's global and system config off, and
# compares its whole stdout, stderr, summary and the origin's tag.
#
#   bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/move-deployed-host.sh"
  # The suite's own git calls (the arrange steps, outside `env -i`) read no repository, user or
  # system setting from the caller's environment, and commit as a fixed identity.
  while read -r name; do unset "$name"; done < <(compgen -e GIT_)
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=test GIT_COMMITTER_NAME=test \
    GIT_AUTHOR_EMAIL=test@example.invalid GIT_COMMITTER_EMAIL=test@example.invalid
  tree="$BATS_TEST_TMPDIR"
  # the line that hides the token's http header in the log: x-access-token:token-value in base64
  mask_line='::add-mask::eC1hY2Nlc3MtdG9rZW46dG9rZW4tdmFsdWU='
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: a clone of a bare origin with three commits and deployed/host on the first, which
# sets first, second and third
setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp"
  git init -q --bare -b main "$tree/origin.git"
  git clone -q "$tree/origin.git" "$tree/clone" 2> /dev/null
  # no auto maintenance: a commit's, a fetch's or a push's detached repack could still write into
  # a repository while bats removes the case tree
  git -C "$tree/origin.git" config maintenance.auto false
  git -C "$tree/clone" config maintenance.auto false
  git -C "$tree/clone" commit -q --allow-empty -m first
  first="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" commit -q --allow-empty -m second
  second="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" commit -q --allow-empty -m third
  third="$(git -C "$tree/clone" rev-parse HEAD)"
  git -C "$tree/clone" push -q origin main "$first:refs/tags/deployed/host"
  : > "$tree/summary"
}

# run_script <args…>: the script in the case's clone
run_script() {
  run --separate-stderr env -C "$tree/clone" -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GH_TOKEN=token-value GITHUB_REPOSITORY=zgeoff/cloud \
    GITHUB_STEP_SUMMARY="$tree/summary" REMOTE_URL="$tree/origin.git" bash "$script" "$@"
}

@test "it moves the tag while it holds the value the job read" {
  local first second third
  setup_test "$tree"

  run_script "$third" "$first"

  assert_success
  assert_output - << EOF
$mask_line
deployed/host moved to $third.
EOF
  refute_stderr
  run -0 diff - "$tree/summary" <<< "deployed/host moved to $third."
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/tag"
  run -0 diff - "$tree/tag" <<< "$third"
}

@test "it refuses to move a tag that a newer switch moved meanwhile" {
  local first second third
  setup_test "$tree"
  git -C "$tree/clone" push -q --force origin "$second:refs/tags/deployed/host"

  run_script "$third" "$first"

  assert_failure 1
  assert_output - << EOF
$mask_line
::error::The host runs $third, but deployed/host did not move from $first (git exited 1): a newer switch may have moved it. Check the host's running commit and the tag, then move the tag by hand: docs/runbooks/host-switches.md.
EOF
  assert_stderr - << EOF
To $tree/origin.git
 ! [rejected]        $third -> deployed/host (stale info)
error: failed to push some refs to '$tree/origin.git'
EOF
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/tag"
  run -0 diff - "$tree/tag" <<< "$second"
  run -0 diff /dev/null "$tree/summary"
}

@test "it moves the tag from the value a newer switch moved it to when the job read that value" {
  local first second third
  setup_test "$tree"
  git -C "$tree/clone" push -q --force origin "$second:refs/tags/deployed/host"

  run_script "$third" "$second"

  assert_success
  git -C "$tree/origin.git" rev-parse refs/tags/deployed/host > "$tree/tag"
  run -0 diff - "$tree/tag" <<< "$third"
}

@test "it fails with git's status when the remote is unreachable" {
  local first second third
  setup_test "$tree"

  run --separate-stderr env -C "$tree/clone" -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GH_TOKEN=token-value GITHUB_REPOSITORY=zgeoff/cloud \
    GITHUB_STEP_SUMMARY="$tree/summary" REMOTE_URL="$tree/missing.git" bash "$script" "$third" "$first"

  assert_failure 128
  assert_output - << EOF
$mask_line
::error::The host runs $third, but deployed/host did not move from $first (git exited 128): a newer switch may have moved it. Check the host's running commit and the tag, then move the tag by hand: docs/runbooks/host-switches.md.
EOF
  run -0 diff /dev/null "$tree/summary"
}

@test "it fails with a usage error when it gets one argument" {
  local first second third
  setup_test "$tree"

  run_script "$third"

  assert_failure 2
  refute_output
  assert_stderr 'usage: move-deployed-host.sh <revision> <held tag value>'
}
