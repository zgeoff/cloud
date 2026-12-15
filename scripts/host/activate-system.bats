#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for host/activate-system.sh: with the host's state folder, lock file, profile and running
# system in the case tree, and nix-env and the system's switch-to-configuration as stand-ins that log
# their argv, it takes the switch lock, refuses a switch whose expected commit is not the one the
# host records for its running system, points the profile at the system, records the commit and runs
# switch-to-configuration with the lock's descriptor closed. It refuses without waiting while another
# switch holds the lock, passes a failing activation's status back, and skips the commit comparison
# when it gets no expected commit. The real flock and readlink run on the case tree.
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

# setup_test <tree>: a running system recorded for commit aaaa, a new system whose
# switch-to-configuration logs its argv and whether it kept the lock's descriptor, and a nix-env that
# logs its argv
setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp" "$tree/state" "$tree/run" "$tree/store/running" \
    "$tree/store/new/bin"
  ln -s "$tree/store/running" "$tree/current"
  echo "aaaa $tree/store/running" > "$tree/state/switches"
  cat > "$tree/bin/nix-env" << 'STUB'
#!/usr/bin/env bash
printf 'nix-env %s\n' "$*" >> "$STUB_LOG"
STUB
  cat > "$tree/store/new/bin/switch-to-configuration" << 'STUB'
#!/usr/bin/env bash
# a descriptor 9 that is still open means the activation kept the lock
if { true >&9; } 2> /dev/null; then kept=kept; else kept=closed; fi
printf 'switch-to-configuration %s lock %s\n' "$*" "$kept" >> "$STUB_LOG"
exit "${STUB_ACTIVATE_STATUS:-0}"
STUB
  chmod +x "$tree/bin/nix-env" "$tree/store/new/bin/switch-to-configuration"
  : > "$tree/calls"
}

# run_script <args…>: the script under `env -i`, with the case's state and lock
run_script() {
  run --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" \
    STATE_DIR="$tree/state" LOCK_FILE="$tree/run/lock" PROFILE="$tree/profile" CURRENT_SYSTEM="$tree/current" \
    STUB_LOG="$tree/calls" STUB_ACTIVATE_STATUS="${activate_status:-0}" bash "$script" "$@"
}

@test "it activates the system when the host records the expected commit" {
  setup_test "$tree"

  run_script "$tree/store/new" bbbb aaaa

  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/calls" << EOF
nix-env -p $tree/profile --set $tree/store/new
switch-to-configuration switch lock closed
EOF
  run -0 diff - "$tree/state/switches" << EOF
aaaa $tree/store/running
bbbb $tree/store/new
EOF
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
}

@test "it refuses when the host records no commit for its running system" {
  setup_test "$tree"
  : > "$tree/state/switches"

  run_script "$tree/store/new" bbbb aaaa

  assert_failure 70
  assert_stderr "refused: the host records no commit for its running system $tree/store/running, but deployed/host held aaaa when this switch started; a newer switch ran, or the tag is stale"
  run -0 diff /dev/null "$tree/calls"
}

@test "it activates with no commit comparison when it gets no expected commit" {
  setup_test "$tree"
  echo "cccc $tree/store/running" >> "$tree/state/switches"

  run_script "$tree/store/new" bbbb ''

  assert_success
  run -0 diff - "$tree/calls" << EOF
nix-env -p $tree/profile --set $tree/store/new
switch-to-configuration switch lock closed
EOF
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
}

@test "it passes the activation's failure status back after it records the commit" {
  setup_test "$tree"
  activate_status=4

  run_script "$tree/store/new" bbbb aaaa

  assert_failure 4
  run -0 diff - "$tree/state/switches" << EOF
aaaa $tree/store/running
bbbb $tree/store/new
EOF
}

@test "it fails with a usage error when it gets one argument" {
  setup_test "$tree"

  run_script "$tree/store/new"

  assert_failure 2
  assert_stderr "usage: activate-system.sh <system> <commit> [<expected commit>]"
}
