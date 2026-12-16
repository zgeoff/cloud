#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for host/activate-system.sh: with the host's state folder, lock file, profile and running
# system in the case tree, and nix-env and each system's switch-to-configuration as stand-ins that
# log their argv, it takes the switch lock, refuses a switch whose expected commit is not the one the
# host records for its running system, records the running system as the previous one, points the
# profile at the system, records the commit and runs switch-to-configuration with the lock's
# descriptor closed. A rollback switches to the recorded previous system, and refuses when a later
# switch ran. Both refuse without waiting while another switch holds the lock and pass a failing
# activation's status back. The real flock and readlink run on the case tree.
#
#   bash scripts/run-bats.sh

setup_file() {
  load '../src/test-utils/bats/setup'
}

setup() {
  load '../src/test-utils/bats/setup'
  load '../src/test-utils/shell/wait-for.sh'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/activate-system.sh"
  tree="$BATS_TEST_TMPDIR"
  holder=
}

teardown() {
  stop_timeout_watchdog
  if [ -n "$holder" ]; then kill "$holder" 2> /dev/null || true; fi
}

# setup_test <tree>: a running system recorded for commit aaaa, a running and a new system whose
# switch-to-configuration logs its system, its argv and whether it kept the lock's descriptor, and a
# nix-env that logs its argv
setup_test() {
  local tree="$1" system
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp" "$tree/state" "$tree/run"
  for system in running new; do
    mkdir -p "$tree/store/$system/bin"
    cat > "$tree/store/$system/bin/switch-to-configuration" << 'STUB'
#!/usr/bin/env bash
# a descriptor 9 that is still open means the activation kept the lock
if { true >&9; } 2> /dev/null; then kept=kept; else kept=closed; fi
printf '%s %s lock %s\n' "$0" "$*" "$kept" >> "$STUB_LOG"
exit "${STUB_ACTIVATE_STATUS:-0}"
STUB
    chmod +x "$tree/store/$system/bin/switch-to-configuration"
  done
  ln -s "$tree/store/running" "$tree/current"
  echo "aaaa $tree/store/running" > "$tree/state/switches"
  cat > "$tree/bin/nix-env" << 'STUB'
#!/usr/bin/env bash
printf 'nix-env %s\n' "$*" >> "$STUB_LOG"
STUB
  chmod +x "$tree/bin/nix-env"
  : > "$tree/calls"
}

# run_script <args…>: the script under `env -i`, with the case's state and lock
run_script() {
  run --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" \
    STATE_DIR="$tree/state" LOCK_FILE="$tree/run/lock" PROFILE="$tree/profile" CURRENT_SYSTEM="$tree/current" \
    STUB_LOG="$tree/calls" STUB_ACTIVATE_STATUS="${activate_status:-0}" bash "$script" "$@"
}

@test "it activates the system and records the running one as previous when the host records the expected commit" {
  setup_test "$tree"

  run_script "$tree/store/new" bbbb aaaa

  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/calls" << EOF
nix-env -p $tree/profile --set $tree/store/new
$tree/store/new/bin/switch-to-configuration switch lock closed
EOF
  run -0 diff - "$tree/state/switches" << EOF
aaaa $tree/store/running
bbbb $tree/store/new
EOF
  run -0 diff - "$tree/state/previous" <<< "aaaa $tree/store/running"
}

@test "it refuses a system when the host records another commit than the expected one" {
  setup_test "$tree"
  echo "cccc $tree/store/running" >> "$tree/state/switches"

  run_script "$tree/store/new" bbbb aaaa

  assert_failure 70
  refute_output
  assert_stderr "refused: the host records cccc for its running system $tree/store/running, but deployed/host held aaaa when this switch started; a newer switch ran, or the tag is stale"
  run -0 diff /dev/null "$tree/calls"
  run -0 diff - "$tree/state/switches" << EOF
aaaa $tree/store/running
cccc $tree/store/running
EOF
  [ ! -e "$tree/state/previous" ]
}

@test "it refuses when the host records no commit for its running system" {
  setup_test "$tree"
  : > "$tree/state/switches"

  run_script "$tree/store/new" bbbb aaaa

  assert_failure 70
  refute_output
  assert_stderr "refused: the host records no commit for its running system $tree/store/running, but deployed/host held aaaa when this switch started; a newer switch ran, or the tag is stale"
  run -0 diff /dev/null "$tree/calls"
  run -0 diff /dev/null "$tree/state/switches"
  [ ! -e "$tree/state/previous" ]
}

@test "it activates with no commit comparison when it gets no expected commit" {
  setup_test "$tree"
  echo "cccc $tree/store/running" >> "$tree/state/switches"

  run_script "$tree/store/new" bbbb ''

  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/calls" << EOF
nix-env -p $tree/profile --set $tree/store/new
$tree/store/new/bin/switch-to-configuration switch lock closed
EOF
  run -0 diff - "$tree/state/previous" <<< "cccc $tree/store/running"
}

@test "it records the previous system's commit as unknown when the host records none and no commit is expected" {
  setup_test "$tree"
  : > "$tree/state/switches"

  run_script "$tree/store/new" bbbb ''

  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/calls" << EOF
nix-env -p $tree/profile --set $tree/store/new
$tree/store/new/bin/switch-to-configuration switch lock closed
EOF
  run -0 diff - "$tree/state/previous" <<< "unknown $tree/store/running"
}

@test "it refuses without waiting while another switch holds the lock" {
  setup_test "$tree"
  flock "$tree/run/lock" sleep 60 &
  holder=$!
  # shellcheck disable=SC2016 # $0 is the inner shell's first argument, the lock file
  wait_for 5 'the holder to take the lock' bash -c '! flock -n "$0" true' "$tree/run/lock"

  run_script "$tree/store/new" bbbb aaaa

  assert_failure 75
  refute_output
  assert_stderr "refused: another switch holds $tree/run/lock"
  run -0 diff /dev/null "$tree/calls"
  run -0 diff - "$tree/state/switches" <<< "aaaa $tree/store/running"
  [ ! -e "$tree/state/previous" ]
}

@test "it passes the activation's failure status back after it records the commit" {
  setup_test "$tree"
  activate_status=4

  run_script "$tree/store/new" bbbb aaaa

  assert_failure 4
  refute_output
  refute_stderr
  run -0 diff - "$tree/calls" << EOF
nix-env -p $tree/profile --set $tree/store/new
$tree/store/new/bin/switch-to-configuration switch lock closed
EOF
  run -0 diff - "$tree/state/switches" << EOF
aaaa $tree/store/running
bbbb $tree/store/new
EOF
}

@test "it rolls a failed switch back to the recorded previous system, wherever the running system points" {
  setup_test "$tree"
  printf '%s\n' "bbbb $tree/store/new" >> "$tree/state/switches"
  echo "aaaa $tree/store/running" > "$tree/state/previous"
  ln -sfn "$tree/store/new" "$tree/current"

  run_script --roll-back "$tree/store/new" bbbb

  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/calls" << EOF
nix-env -p $tree/profile --set $tree/store/running
$tree/store/running/bin/switch-to-configuration switch lock closed
EOF
  run -0 diff - "$tree/state/switches" << EOF
aaaa $tree/store/running
bbbb $tree/store/new
aaaa $tree/store/running
EOF
}

@test "it passes the rollback's failure status back after it records the previous system" {
  setup_test "$tree"
  printf '%s\n' "bbbb $tree/store/new" >> "$tree/state/switches"
  echo "aaaa $tree/store/running" > "$tree/state/previous"
  activate_status=4

  run_script --roll-back "$tree/store/new" bbbb

  assert_failure 4
  refute_output
  refute_stderr
  run -0 diff - "$tree/calls" << EOF
nix-env -p $tree/profile --set $tree/store/running
$tree/store/running/bin/switch-to-configuration switch lock closed
EOF
}

@test "it refuses a rollback when a later switch ran after the failed one" {
  setup_test "$tree"
  printf '%s\n' "bbbb $tree/store/new" "cccc $tree/store/running" >> "$tree/state/switches"
  echo "aaaa $tree/store/running" > "$tree/state/previous"

  run_script --roll-back "$tree/store/new" bbbb

  assert_failure 70
  refute_output
  assert_stderr "refused: the host's last switch is 'cccc $tree/store/running', not the failed bbbb $tree/store/new, so a later switch ran"
  run -0 diff /dev/null "$tree/calls"
  run -0 diff - "$tree/state/switches" << EOF
aaaa $tree/store/running
bbbb $tree/store/new
cccc $tree/store/running
EOF
}

@test "it refuses a rollback when the host records no switch" {
  setup_test "$tree"
  rm "$tree/state/switches"
  echo "aaaa $tree/store/running" > "$tree/state/previous"

  run_script --roll-back "$tree/store/new" bbbb

  assert_failure 70
  refute_output
  assert_stderr "refused: the host's last switch is 'none', not the failed bbbb $tree/store/new, so a later switch ran"
  run -0 diff /dev/null "$tree/calls"
}

@test "it fails a rollback when the host records no previous system" {
  setup_test "$tree"
  printf '%s\n' "bbbb $tree/store/new" >> "$tree/state/switches"

  run_script --roll-back "$tree/store/new" bbbb

  assert_failure 1
  refute_output
  assert_stderr "the host names no previous system to roll back to (none)"
  run -0 diff /dev/null "$tree/calls"
}

@test "it fails a rollback when the recorded previous system is gone from the store" {
  setup_test "$tree"
  printf '%s\n' "bbbb $tree/store/new" >> "$tree/state/switches"
  echo "aaaa $tree/store/collected" > "$tree/state/previous"

  run_script --roll-back "$tree/store/new" bbbb

  assert_failure 1
  refute_output
  assert_stderr "the host names no previous system to roll back to (aaaa $tree/store/collected)"
  run -0 diff /dev/null "$tree/calls"
}

@test "it refuses a rollback without waiting while another switch holds the lock" {
  setup_test "$tree"
  printf '%s\n' "bbbb $tree/store/new" >> "$tree/state/switches"
  echo "aaaa $tree/store/running" > "$tree/state/previous"
  flock "$tree/run/lock" sleep 60 &
  holder=$!
  # shellcheck disable=SC2016 # $0 is the inner shell's first argument, the lock file
  wait_for 5 'the holder to take the lock' bash -c '! flock -n "$0" true' "$tree/run/lock"

  run_script --roll-back "$tree/store/new" bbbb

  assert_failure 75
  refute_output
  assert_stderr "refused: another switch holds $tree/run/lock"
  run -0 diff /dev/null "$tree/calls"
}

@test "it fails with a usage error when it gets one argument" {
  setup_test "$tree"

  run_script "$tree/store/new"

  assert_failure 2
  refute_output
  assert_stderr "usage: activate-system.sh <system> <commit> [<expected commit>] | --roll-back <failed system> <failed commit>"
  run -0 diff /dev/null "$tree/calls"
}

@test "it fails with a usage error when a rollback gets one argument" {
  setup_test "$tree"

  run_script --roll-back "$tree/store/new"

  assert_failure 2
  refute_output
  assert_stderr "usage: activate-system.sh <system> <commit> [<expected commit>] | --roll-back <failed system> <failed commit>"
  run -0 diff /dev/null "$tree/calls"
}
