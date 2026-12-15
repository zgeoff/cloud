#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for fail-held-prod-apply.sh: it fails a held run with an error that names the held revision
# and the runbook section to follow, passes an applied run, and refuses an unknown outcome or a
# missing revision as a usage error. Each case runs the script under `env -i` and compares its whole
# stdout and stderr.
#
#   bash scripts/run-bats.sh
#   CASE='held' bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  script="$BATS_TEST_DIRNAME/fail-held-prod-apply.sh"
  tree="$BATS_TEST_TMPDIR"
  mkdir "$tree/home" "$tree/tmp"
}

teardown() {
  stop_timeout_watchdog
}

@test "it fails a held run and names the runbook section to follow" {
  run -1 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" \
    OUTCOME=held REVISION=2222222222222222222222222222222222222222 \
    bash "$script"

  assert_output '::error::The guard held the apply of revision 2222222222222222222222222222222222222222, so prod is behind main. Follow docs/runbooks/prod-apply.md#answer-a-held-run.'
  refute_stderr
}

@test "it fails a run whose apply waits on a host switch and names the switch runbook" {
  run -1 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" \
    OUTCOME= HOST_HELD=true REVISION=2222222222222222222222222222222222222222 \
    bash "$script"

  assert_output '::error::The apply of revision 2222222222222222222222222222222222222222 is held until the host is switched, so prod is behind main. Follow docs/runbooks/prod-apply.md#read-a-held-failed-or-skipped-switch.'
  refute_stderr
}

@test "it passes a run that applied" {
  run -0 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" \
    OUTCOME=apply REVISION=2222222222222222222222222222222222222222 \
    bash "$script"

  refute_output
  refute_stderr
}

@test "it refuses an outcome it does not know as a usage error" {
  run -2 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" \
    OUTCOME=Held REVISION=2222222222222222222222222222222222222222 \
    bash "$script"

  refute_output
  assert_stderr "fail-held-prod-apply: OUTCOME is 'Held', not apply or held"
}

@test "it refuses a missing revision as a usage error" {
  run -2 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" \
    OUTCOME=held \
    bash "$script"

  refute_output
  assert_stderr 'fail-held-prod-apply: set REVISION'
}
