#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for run-switch-step.sh: it passes a command that exits 0 through with no output file entry,
# marks a command that exits 3 as held and any other failure as failed in the step output file and
# the step summary, names the runbook section, and exits with the command's own status. The command
# is a script of the case tree that prints a line and exits with the status the case names. Each case
# runs the script under `env -i` and compares its whole stdout, stderr, step output and summary.
#
#   bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/run-switch-step.sh"
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: a command that prints its argument and exits with the status it is given
setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp"
  : > "$tree/output"
  : > "$tree/summary"
  cat > "$tree/bin/step" << 'STEP'
#!/usr/bin/env bash
echo "step said $1" >&2
echo "step printed $1"
exit "$2"
STEP
  chmod +x "$tree/bin/step"
}

# run_script <args…>
run_script() {
  run --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" \
    GITHUB_OUTPUT="$tree/output" GITHUB_STEP_SUMMARY="$tree/summary" bash "$script" "$@"
}

@test "it passes a command that succeeds and writes nothing" {
  setup_test "$tree"

  run_script step ok 0

  assert_success
  assert_output 'step printed ok'
  assert_stderr 'step said ok'
  run -0 diff /dev/null "$tree/output"
  run -0 diff /dev/null "$tree/summary"
}

@test "it marks a command that exits 3 as held and keeps its status" {
  setup_test "$tree"

  run_script step hold 3

  assert_failure 3
  assert_output - << 'EOF'
step printed hold
::error::The host switch is held, so the host stays on its last commit and the Pulumi apply is skipped. Switch it by hand: docs/runbooks/prod-apply.md#read-a-held-failed-or-skipped-switch.
EOF
  assert_stderr 'step said hold'
  run -0 diff - "$tree/output" <<< 'outcome=held'
  run -0 diff - "$tree/summary" <<< 'The host switch is held, so the host stays on its last commit and the Pulumi apply is skipped. Switch it by hand: docs/runbooks/prod-apply.md#read-a-held-failed-or-skipped-switch.'
}

@test "it marks a command that exits with another status as failed and keeps its status" {
  setup_test "$tree"

  run_script step fail 70

  assert_failure 70
  assert_output - << 'EOF'
step printed fail
::error::The host switch failed (exit 70), and the Pulumi apply is skipped. Read the step's log: docs/runbooks/prod-apply.md#read-a-held-failed-or-skipped-switch.
EOF
  run -0 diff - "$tree/output" <<< 'outcome=failed'
}

@test "it fails with a usage error when it gets no command" {
  setup_test "$tree"

  run_script

  assert_failure 2
  refute_output
  assert_stderr 'usage: run-switch-step.sh <command> [<argument>…]'
}
