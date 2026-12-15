#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for decide-prod-apply.sh: against a real git repository in the case tree, with origin/main
# and the deployed/prod tag set by each case, it decides whether the commit a main run tested needs
# the prod apply, writes the decision and the revision to the step output file, says in the step
# summary when nothing applies, and refuses a commit off main, a missing tag and a tag that has left
# main. Each case runs the script under `env -i` with git's global and system config off, and
# compares its whole stdout, stderr, step output and step summary.
#
#   bash scripts/run-bats.sh
#   CASE='pin bump' bash scripts/run-bats.sh

# shellcheck disable=SC2030,SC2031 # each case sets head in the arrange helper, and reads it in the case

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
  run --separate-stderr env -C "$tree/repo" -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
    GITHUB_OUTPUT="$tree/output" GITHUB_STEP_SUMMARY="$tree/summary" REVISION="$1" \
    HOST_SWITCH_ENABLED="${host_switch_enabled:-}" \
    bash "$script"
}

@test "it decides an apply of the commit when it changes a pulumi input" {
  local head
  setup_test "$tree"
  git -C "$tree/repo" tag deployed/prod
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
host_held=false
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
  assert_output "No commit after deployed/prod at $deployed up to $head changes a Pulumi input, so nothing applied."
  refute_stderr
  run -0 diff - "$tree/output" << EOF
apply=false
revision=$head
host_held=false
EOF
  run -0 diff - "$tree/summary" <<< "No commit after deployed/prod at $deployed up to $head changes a Pulumi input, so nothing applied."
}

@test "it decides an apply of a revert that restores the deployed pulumi inputs" {
  local revert
  setup_test "$tree"
  mkdir "$tree/repo/infra"
  echo 'example:cpu: 2' > "$tree/repo/infra/Pulumi.prod.yaml"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'add the program'
  git -C "$tree/repo" tag deployed/prod
  echo 'example:cpu: 4' > "$tree/repo/infra/Pulumi.prod.yaml"
  git -C "$tree/repo" commit -qam 'resize the program'
  git -C "$tree/repo" revert --no-edit HEAD > /dev/null
  revert="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD

  run_script "$revert"
  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/output" << EOF
apply=true
revision=$revert
host_held=false
EOF
}

@test "it decides an apply of a pin bump that merges after a merge with no pulumi input" {
  local bump
  setup_test "$tree"
  mkdir "$tree/repo/infra" "$tree/repo/nixos"
  echo 'example:imageTag: 1.0.0' > "$tree/repo/infra/Pulumi.prod.yaml"
  echo '{ version = "1.0.0"; }' > "$tree/repo/nixos/agent.nix"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'add the program and the host'
  git -C "$tree/repo" tag deployed/prod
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
host_held=false
EOF
}

@test "it fails rather than skipping the apply when git cannot read the commits since the tag" {
  local head tree_id
  setup_test "$tree"
  git -C "$tree/repo" tag deployed/prod
  mkdir "$tree/repo/infra"
  echo 'export {};' > "$tree/repo/infra/index.ts"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'change the program'
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD
  # the head commit's root tree, which only the path-limited history walk reads: the ancestry checks
  # read commits alone
  tree_id="$(git -C "$tree/repo" rev-parse 'HEAD^{tree}')"
  rm -f "$tree/repo/.git/objects/${tree_id:0:2}/${tree_id:2}"

  run_script "$head"
  assert_failure 128
  refute_output
  assert_stderr "fatal: unable to read tree ($tree_id)"
  run -0 diff /dev/null "$tree/output"
  run -0 diff /dev/null "$tree/summary"
}

# a repository with deployed/prod and deployed/host on the first commit, and a commit after them that
# changes a Pulumi input and, when <host path> is not empty, that host input too. It sets head.
arrange_infra_and_host_change() {
  local host_path="$1"
  setup_test "$tree"
  git -C "$tree/repo" tag deployed/prod
  git -C "$tree/repo" tag deployed/host
  mkdir "$tree/repo/infra"
  echo 'export {};' > "$tree/repo/infra/index.ts"
  if [ -n "$host_path" ]; then
    mkdir -p "$tree/repo/$(dirname "$host_path")"
    echo '{ }' > "$tree/repo/$host_path"
  fi
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'change the program'
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD
}

@test "it holds the run when a host input after deployed host needs a switch first" {
  local first head
  arrange_infra_and_host_change nixos/modules/model-gateway.nix
  first="$(git -C "$tree/repo" rev-parse deployed/host)"
  host_switch_enabled=true

  run_script "$head"
  assert_success
  assert_output - << EOF
::error::deployed/host at $first lacks a host input that $head changes, so the run is held until the host is switched: docs/runbooks/host-switches.md.
deployed/host at $first lacks a host input that $head changes, so the run is held until the host is switched: docs/runbooks/host-switches.md.
EOF
  refute_stderr
  run -0 diff - "$tree/output" << EOF
apply=false
revision=$head
host_held=true
EOF
  run -0 diff - "$tree/summary" <<< "deployed/host at $first lacks a host input that $head changes, so the run is held until the host is switched: docs/runbooks/host-switches.md."
}

@test "it holds a run that changes no pulumi input while a held switch leaves the host behind" {
  local first head
  setup_test "$tree"
  git -C "$tree/repo" tag deployed/prod
  git -C "$tree/repo" tag deployed/host
  first="$(git -C "$tree/repo" rev-parse HEAD)"
  mkdir -p "$tree/repo/nixos/modules" "$tree/repo/docs"
  echo '{ }' > "$tree/repo/nixos/modules/model-gateway.nix"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'add a gateway route'
  echo notes > "$tree/repo/docs/notes.md"
  git -C "$tree/repo" add -A
  git -C "$tree/repo" commit -qm 'change the docs'
  head="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" update-ref refs/remotes/origin/main HEAD
  host_switch_enabled=true

  run_script "$head"
  assert_success
  run -0 diff - "$tree/output" << EOF
apply=false
revision=$head
host_held=true
EOF
  run -0 grep -c "deployed/host at $first lacks a host input that $head changes" "$tree/summary"
}

@test "it applies when deployed host already holds the revision with a host input" {
  local head
  arrange_infra_and_host_change nixos/modules/model-gateway.nix
  git -C "$tree/repo" tag -f deployed/host "$head" > /dev/null
  host_switch_enabled=true

  run_script "$head"
  assert_success
  refute_output
  run -0 diff - "$tree/output" << EOF
apply=true
revision=$head
host_held=false
EOF
}

@test "it applies when no commit after deployed host touches a host input" {
  local head
  arrange_infra_and_host_change ''
  host_switch_enabled=true

  run_script "$head"
  assert_success
  refute_output
  run -0 diff - "$tree/output" << EOF
apply=true
revision=$head
host_held=false
EOF
}

@test "it applies over a stale host when the host switch identity is not set" {
  local head
  arrange_infra_and_host_change nixos/modules/model-gateway.nix
  host_switch_enabled=false

  run_script "$head"
  assert_success
  refute_output
  run -0 diff - "$tree/output" << EOF
apply=true
revision=$head
host_held=false
EOF
}

@test "it holds the run when deployed host is no ancestor of the revision" {
  local head side
  arrange_infra_and_host_change ''
  git -C "$tree/repo" checkout -q -b side deployed/prod
  git -C "$tree/repo" commit -q --allow-empty -m 'a commit off the revision'
  side="$(git -C "$tree/repo" rev-parse HEAD)"
  git -C "$tree/repo" tag -f deployed/host "$side" > /dev/null
  host_switch_enabled=true

  run_script "$head"
  assert_success
  assert_output - << EOF
::error::deployed/host at $side is not an ancestor of $head, so the host may run something else; the run is held. Switch the host by hand: docs/runbooks/host-switches.md.
deployed/host at $side is not an ancestor of $head, so the host may run something else; the run is held. Switch the host by hand: docs/runbooks/host-switches.md.
EOF
  run -0 diff - "$tree/output" << EOF
apply=false
revision=$head
host_held=true
EOF
}
