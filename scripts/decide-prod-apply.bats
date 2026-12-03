#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for decide-prod-apply.sh: against a real git repository in the case tree, with origin/main
# and the deployed/prod tag set by each case, it decides whether the commit a main run tested needs
# the prod apply, writes the decision and the tag's commit to the step output file, says in the step
# summary when nothing applies, and refuses a commit off main, a missing tag and a tag that has left
# main. Each case runs the script under `env -i` with git's global and system config off, and
# compares its whole stdout, stderr, step output and step summary.
#
#   bash scripts/run-bats.sh
#   CASE='pin bump' bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/decide-prod-apply.sh"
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

setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp" "$tree/repo"
  : > "$tree/output"
  : > "$tree/summary"
  git -C "$tree/repo" init -q -b main
  # no auto maintenance: a commit's detached repack could still write into the repository while
  # bats removes the case tree
  git -C "$tree/repo" config maintenance.auto false
  # boot data: an empty root commit, so HEAD resolves
  git -C "$tree/repo" commit -q --allow-empty -m 'start the history'
}

# run_script <revision>: the script at <revision>, in the case's repository
run_script() {
  run --separate-stderr env -C "$tree/repo" -i IMAGES_CHANGED="${IMAGES_CHANGED:-false}" PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    GITHUB_OUTPUT="$tree/output" GITHUB_STEP_SUMMARY="$tree/summary" REVISION="$1" \
    bash "$script"
}

@test "it decides an apply of the commit when it changes a pulumi input" {
  local deployed head
  setup_test "$tree"
  git -C "$tree/repo" tag deployed/prod
  deployed="$(git -C "$tree/repo" rev-parse HEAD)"
  mkdir "$tree/repo/infra"
  echo 'export {};' > "$tree/repo/infra/index.ts"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'change the program'
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD

  run_script "$head"
  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/output" << EOF
apply=true
revision=$head
deployed=$deployed
EOF
  run -0 diff /dev/null "$tree/summary"
}

@test "it decides no apply and says so when no pulumi input changed" {
  local deployed head
  setup_test "$tree"
  git -C "$tree/repo" tag deployed/prod
  deployed="$(git -C "$tree/repo" rev-parse HEAD)"
  mkdir "$tree/repo/docs"
  echo 'notes' > "$tree/repo/docs/notes.md"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'change the docs'
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD

  run_script "$head"
  assert_success
  assert_output "No commit after deployed/prod at $deployed up to $head changes a Pulumi input, and the stack holds every image the run built, so nothing applied."
  refute_stderr
  run -0 diff - "$tree/output" << EOF
apply=false
revision=$head
deployed=$deployed
EOF
  run -0 diff - "$tree/summary" <<< "No commit after deployed/prod at $deployed up to $head changes a Pulumi input, and the stack holds every image the run built, so nothing applied."
}

@test "it decides an apply of a pin bump that merges after a merge with no pulumi input" {
  local deployed bump
  setup_test "$tree"
  mkdir "$tree/repo/infra" "$tree/repo/nixos"
  echo 'example:imageTag: 1.0.0' > "$tree/repo/infra/Pulumi.prod.yaml"
  echo '{ version = "1.0.0"; }' > "$tree/repo/nixos/agent.nix"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'add the program and the host'
  git -C "$tree/repo" tag deployed/prod
  deployed="$(git -C "$tree/repo" rev-parse HEAD)"
  echo '{ version = "2.0.0"; }' > "$tree/repo/nixos/agent.nix"
  git -C "$tree/repo" commit -qam 'bump the host agent'
  echo 'example:imageTag: 1.1.0' > "$tree/repo/infra/Pulumi.prod.yaml"
  git -C "$tree/repo" commit -qam 'bump the image pin'
  bump="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD

  run_script "$bump"
  assert_success
  run -0 diff - "$tree/output" << EOF
apply=true
revision=$bump
deployed=$deployed
EOF
}

@test "it decides an apply when the run built an image that the stack does not hold, with no pulumi input changed" {
  local deployed head
  setup_test "$tree"
  git -C "$tree/repo" tag deployed/prod
  deployed="$(git -C "$tree/repo" rev-parse HEAD)"
  mkdir "$tree/repo/packages"
  echo 'notes' > "$tree/repo/packages/service.ts"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'change a service'
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD

  IMAGES_CHANGED=true run_script "$head"
  assert_success
  refute_output
  run -0 diff - "$tree/output" << EOF
apply=true
revision=$head
deployed=$deployed
EOF
}

@test "it decides no apply for a commit that deployed/prod already holds" {
  local older head
  setup_test "$tree"
  older="$(git -C "$tree/repo" rev-parse HEAD)"
  mkdir "$tree/repo/infra"
  echo 'export {};' > "$tree/repo/infra/index.ts"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'change the program'
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" tag deployed/prod
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD

  run_script "$older"
  assert_success
  assert_output "deployed/prod at $head already holds every Pulumi input of $older, so nothing applied."
  run -0 diff - "$tree/output" << EOF
apply=false
revision=$older
deployed=$head
EOF
}

@test "it refuses a commit that is not on main" {
  local off
  setup_test "$tree"
  git -C "$tree/repo" tag deployed/prod
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD
  git -C "$tree/repo" checkout -q -b side
  git -C "$tree/repo" commit -q --allow-empty -m 'work off main'
  off="$(git -C "$tree/repo" rev-parse HEAD)"

  run_script "$off"
  assert_failure 1
  assert_stderr "$off is not on main"
  run -0 diff /dev/null "$tree/output"
}

@test "it refuses a tag that has left main" {
  local head
  setup_test "$tree"
  git -C "$tree/repo" checkout -q -b side
  git -C "$tree/repo" commit -q --allow-empty -m 'work off main'
  git -C "$tree/repo" tag deployed/prod
  git -C "$tree/repo" checkout -q main
  git -C "$tree/repo" commit -q --allow-empty -m 'merge on main'
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD

  run_script "$head"
  assert_failure 1
  assert_stderr --partial "is not an ancestor of $head; set the tag by hand at the live revision"
}

@test "it stops on a tag git cannot resolve" {
  local head
  setup_test "$tree"
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD

  run_script "$head"
  assert_failure 128
}

@test "it asks for the variables it reads" {
  setup_test "$tree"
  run --separate-stderr env -C "$tree/repo" -i PATH="/usr/bin:/bin" bash "$script"
  assert_failure 2
  assert_stderr "decide-prod-apply: set REVISION"
}
