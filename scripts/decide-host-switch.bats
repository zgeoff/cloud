#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for decide-host-switch.sh: against a real git repository in the case tree, with origin/main
# and the deployed/host tag set by each case, it decides whether the commit a main run tested needs
# a host switch, writes the decision, the revision, the commit the tag holds and the tag's own value
# to the step output file, says in the step summary when nothing switches, stays inert while the
# host-switch identity is unset, and refuses a commit off main and a tag that is no ancestor of the
# revision. Each case runs the script under `env -i` with git's global and system config off, and
# compares its whole stdout, stderr, step output and step summary.
#
#   bash scripts/run-bats.sh
#   CASE='inert' bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/decide-host-switch.sh"
  # The suite's own git calls (the arrange steps, outside `env -i`) read no repository, user or
  # system setting from the caller's environment, and commit as a fixed identity.
  while read -r name; do unset "$name"; done < <(compgen -e GIT_)
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=test GIT_COMMITTER_NAME=test \
    GIT_AUTHOR_EMAIL=test@example.invalid GIT_COMMITTER_EMAIL=test@example.invalid
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test: a repository whose first commit carries the deployed/host tag
setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp" "$tree/repo"
  : > "$tree/output"
  : > "$tree/summary"
  git -C "$tree/repo" init -q -b main
  # no auto maintenance: a commit's detached repack could still write into the repository while
  # bats removes the case tree
  git -C "$tree/repo" config maintenance.auto false
  git -C "$tree/repo" commit -q --allow-empty -m 'start the history'
  git -C "$tree/repo" tag deployed/host
}

# commit_file <path>: commits a new file at <path> and returns its commit in head
commit_file() {
  mkdir -p "$tree/repo/$(dirname "$1")"
  echo content > "$tree/repo/$1"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm "add $1"
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD
}

# commit_stack_config <text> <message>: commits <text> as infra/Pulumi.prod.yaml and returns its
# commit in head
commit_stack_config() {
  mkdir -p "$tree/repo/infra"
  printf '%s' "$1" > "$tree/repo/infra/Pulumi.prod.yaml"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm "$2"
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD
}

# merge_with_resolution <path> <text>: merges a side branch that touches only docs/side.md into
# main, which touched only docs/main.md, and writes <text> to <path> in the merge's resolution
# alone, then returns the merge in head
merge_with_resolution() {
  git -C "$tree/repo" switch -qc side
  mkdir -p "$tree/repo/docs"
  echo side > "$tree/repo/docs/side.md"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'add the side note'
  git -C "$tree/repo" switch -q main
  mkdir -p "$tree/repo/docs"
  echo main > "$tree/repo/docs/main.md"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'add the main note'
  git -C "$tree/repo" merge -q --no-ff --no-commit side > /dev/null 2>&1
  mkdir -p "$tree/repo/$(dirname "$1")"
  printf '%s' "$2" > "$tree/repo/$1"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'merge the side branch'
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD
}

# run_script <revision>: the script at <revision>, in the case's repository, with both halves of
# the switch identity set unless the case sets client_id or audience
run_script() {
  run --separate-stderr env -C "$tree/repo" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    GITHUB_OUTPUT="$tree/output" GITHUB_STEP_SUMMARY="$tree/summary" REVISION="$1" \
    TS_SWITCH_CLIENT_ID="${client_id-example-client}" TS_SWITCH_AUDIENCE="${audience-example-audience}" \
    bash "$script"
}

@test "it decides a switch of the commit when it changes a host input" {
  local head recorded
  setup_test "$tree"
  recorded="$(git -C "$tree/repo" rev-parse HEAD)"
  commit_file nixos/modules/model-gateway.nix

  run_script "$head"
  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/output" << EOF
enabled=true
switch=true
revision=$head
recorded=$recorded
tag=$recorded
EOF
  run -0 diff /dev/null "$tree/summary"
}

@test "it decides a switch of a change to a file the drift check copies" {
  local head
  setup_test "$tree"
  commit_file scripts/hold-prod-lock.sh

  run_script "$head"
  assert_success
  run -0 grep -x 'switch=true' "$tree/output"
}

@test "it decides a switch of a change to the stack's encryption salt, which the drift check embeds" {
  local head recorded
  setup_test "$tree"
  commit_stack_config $'encryptionsalt: v1:old\nconfig:\n  example:cpu: 2\n' 'add the stack config'
  git -C "$tree/repo" tag -f deployed/host > /dev/null
  recorded="$head"
  commit_stack_config $'encryptionsalt: v1:new\nconfig:\n  example:cpu: 2\n' 'rotate the salt'

  run_script "$head"
  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/output" << EOF
enabled=true
switch=true
revision=$head
recorded=$recorded
tag=$recorded
EOF
  run -0 diff /dev/null "$tree/summary"
}

@test "it decides no switch of a change to any other line of the stack config" {
  local head recorded
  setup_test "$tree"
  commit_stack_config $'encryptionsalt: v1:old\nconfig:\n  example:cpu: 2\n' 'add the stack config'
  git -C "$tree/repo" tag -f deployed/host > /dev/null
  recorded="$head"
  commit_stack_config $'encryptionsalt: v1:old\nconfig:\n  example:cpu: 4\n' 'resize'

  run_script "$head"
  assert_success
  assert_output "No commit after deployed/host at $recorded up to $head changes a host input, so nothing switched."
  refute_stderr
  run -0 diff - "$tree/output" << EOF
enabled=true
switch=false
revision=$head
recorded=$recorded
tag=$recorded
EOF
  run -0 diff - "$tree/summary" <<< "No commit after deployed/host at $recorded up to $head changes a host input, so nothing switched."
}

@test "it decides a switch of a merge whose resolution alone changes a host file" {
  local head recorded
  setup_test "$tree"
  recorded="$(git -C "$tree/repo" rev-parse HEAD)"
  merge_with_resolution nixos/modules/model-gateway.nix $'{ }\n'

  run_script "$head"
  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/output" << EOF
enabled=true
switch=true
revision=$head
recorded=$recorded
tag=$recorded
EOF
  run -0 diff /dev/null "$tree/summary"
}

@test "it decides a switch of a merge whose resolution alone changes the encryption salt" {
  local head recorded
  setup_test "$tree"
  commit_stack_config $'encryptionsalt: v1:old\nconfig:\n  example:cpu: 2\n' 'add the stack config'
  git -C "$tree/repo" tag -f deployed/host > /dev/null
  recorded="$head"
  merge_with_resolution infra/Pulumi.prod.yaml $'encryptionsalt: v1:new\nconfig:\n  example:cpu: 2\n'

  run_script "$head"
  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/output" << EOF
enabled=true
switch=true
revision=$head
recorded=$recorded
tag=$recorded
EOF
  run -0 diff /dev/null "$tree/summary"
}

@test "it decides no switch and says so when no host input changed" {
  local head recorded
  setup_test "$tree"
  recorded="$(git -C "$tree/repo" rev-parse HEAD)"
  commit_file docs/notes.md
  commit_file nixos/checks/some-check.nix

  run_script "$head"
  assert_success
  assert_output "No commit after deployed/host at $recorded up to $head changes a host input, so nothing switched."
  refute_stderr
  run -0 diff - "$tree/output" << EOF
enabled=true
switch=false
revision=$head
recorded=$recorded
tag=$recorded
EOF
  run -0 diff - "$tree/summary" <<< "No commit after deployed/host at $recorded up to $head changes a host input, so nothing switched."
}

@test "it decides no switch when deployed host already holds the revision" {
  local head
  setup_test "$tree"
  commit_file nixos/modules/model-gateway.nix
  git -C "$tree/repo" tag -f deployed/host "$head" > /dev/null

  run_script "$head"
  assert_success
  assert_output "deployed/host at $head already holds every host input of $head, so nothing switched."
  run -0 diff - "$tree/output" << EOF
enabled=true
switch=false
revision=$head
recorded=$head
tag=$head
EOF
}

@test "it decides no switch when deployed host is ahead of the revision" {
  local earlier head
  setup_test "$tree"
  commit_file nixos/modules/model-gateway.nix
  earlier="$head"
  commit_file nixos/modules/preview.nix
  git -C "$tree/repo" tag -f deployed/host "$head" > /dev/null

  run_script "$earlier"
  assert_success
  assert_output "deployed/host at $head already holds every host input of $earlier, so nothing switched."
  run -0 diff - "$tree/output" << EOF
enabled=true
switch=false
revision=$earlier
recorded=$head
tag=$head
EOF
}

@test "it switches the revision the run tested, not the head of main" {
  local head recorded tested
  setup_test "$tree"
  recorded="$(git -C "$tree/repo" rev-parse HEAD)"
  commit_file nixos/modules/model-gateway.nix
  tested="$head"
  commit_file docs/notes.md

  run_script "$tested"
  assert_success
  run -0 diff - "$tree/output" << EOF
enabled=true
switch=true
revision=$tested
recorded=$recorded
tag=$recorded
EOF
}

@test "it records the tag's own value, so an annotated tag is the lease's expected value" {
  local head recorded tag
  setup_test "$tree"
  recorded="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" tag -d deployed/host > /dev/null
  git -C "$tree/repo" tag -a -m 'the host' deployed/host
  tag="$(git -C "$tree/repo" rev-parse refs/tags/deployed/host)"
  commit_file nixos/modules/model-gateway.nix

  run_script "$head"
  assert_success
  run -0 diff - "$tree/output" << EOF
enabled=true
switch=true
revision=$head
recorded=$recorded
tag=$tag
EOF
}

@test "it stays inert and says so while the switch identity's client ID is unset" {
  local head
  setup_test "$tree"
  commit_file nixos/modules/model-gateway.nix
  client_id=

  run_script "$head"
  assert_success
  assert_output "The host-switch identity is not set (TS_SWITCH_CLIENT_ID or TS_SWITCH_AUDIENCE is empty), so the host was not switched. Set it up as docs/runbooks/prod-apply.md#set-up-the-host-switch-identity says."
  refute_stderr
  run -0 diff - "$tree/output" << EOF
enabled=false
switch=false
EOF
  run -0 diff - "$tree/summary" <<< "The host-switch identity is not set (TS_SWITCH_CLIENT_ID or TS_SWITCH_AUDIENCE is empty), so the host was not switched. Set it up as docs/runbooks/prod-apply.md#set-up-the-host-switch-identity says."
}

@test "it stays inert while only the switch identity's audience is unset" {
  local head
  setup_test "$tree"
  commit_file nixos/modules/model-gateway.nix
  audience=

  run_script "$head"
  assert_success
  assert_output "The host-switch identity is not set (TS_SWITCH_CLIENT_ID or TS_SWITCH_AUDIENCE is empty), so the host was not switched. Set it up as docs/runbooks/prod-apply.md#set-up-the-host-switch-identity says."
  refute_stderr
  run -0 diff - "$tree/output" << EOF
enabled=false
switch=false
EOF
  run -0 diff - "$tree/summary" <<< "The host-switch identity is not set (TS_SWITCH_CLIENT_ID or TS_SWITCH_AUDIENCE is empty), so the host was not switched. Set it up as docs/runbooks/prod-apply.md#set-up-the-host-switch-identity says."
}

@test "it fails when the revision is not on main" {
  local head
  setup_test "$tree"
  commit_file nixos/modules/model-gateway.nix
  git -C "$tree/repo" update-ref refs/remotes/origin/main "$(git -C "$tree/repo" rev-parse deployed/host)"

  run_script "$head"
  assert_failure 1
  refute_output
  assert_stderr "$head is not on main"
  run -0 diff /dev/null "$tree/output"
}

@test "it fails when deployed host is no ancestor of the revision" {
  local head side
  setup_test "$tree"
  git -C "$tree/repo" checkout -q -b side
  git -C "$tree/repo" commit -q --allow-empty -m 'a commit off the revision'
  side="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" tag -f deployed/host "$side" > /dev/null
  git -C "$tree/repo" checkout -q main
  commit_file nixos/modules/model-gateway.nix

  run_script "$head"
  assert_failure 1
  refute_output
  assert_stderr "decide-host-switch: deployed/host at $side is not an ancestor of $head; set the tag by hand at the live revision"
  run -0 diff /dev/null "$tree/output"
}

@test "it fails with git's status when the tag is missing" {
  local head
  setup_test "$tree"
  commit_file nixos/modules/model-gateway.nix
  git -C "$tree/repo" tag -d deployed/host > /dev/null

  run_script "$head"
  assert_failure 128
  refute_output
  assert_stderr "fatal: Needed a single revision"
  run -0 diff /dev/null "$tree/output"
}

@test "it fails with a usage error when the revision is missing" {
  setup_test "$tree"

  run_script ""
  assert_failure 2
  refute_output
  assert_stderr "decide-host-switch: set REVISION"
}
