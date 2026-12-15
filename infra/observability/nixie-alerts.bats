#!/usr/bin/env bats
# bats file_tags=suite:alert-rules
# Test for the nixie probes' rules, NixieTurnsFailing and NixieDegraded, in promtool: it tests the
# rules that build-alert-rules.ts builds against the probe_success that the blackbox exporter's
# modules, which build-nixie-probe-values.ts builds, measure for each kind of readiness body. The
# test fixes each measurement: a failing conversation turns part or a missing one measures 0 under
# nixie_turns, and a degraded body measures 0 under nixie_status. Each case compares promtool's
# whole output and exit status.
#
#   bash scripts/run-bats.sh alert-rules
#   CASE='degraded' bash scripts/run-bats.sh alert-rules

setup_file() {
  load '../../scripts/src/test-utils/bats/setup'
}

setup() {
  load '../../scripts/src/test-utils/bats/setup'
  load '../../scripts/src/test-utils/shell/run-promtool-test.sh'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  repo="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
  tree="$BATS_TEST_TMPDIR"
  url="http://nixie.example.invalid/health/ready"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: the rules as JSON from the repo's builder
setup_test() {
  local tree="$1"
  mkdir -p "$tree/config"
  (cd "$repo" && TREE="$tree" URL="$url" bun -e "
    import { buildAlertRules } from './infra/observability/build-alert-rules.ts';
    const tree = process.env.TREE ?? '';
    const url = process.env.URL ?? '';
    await Bun.write(tree + '/config/rules.json', JSON.stringify({ groups: buildAlertRules({ nixieReadinessURL: url }) }));
  ")
}

# run_rule_test <tree> <target> <alert> <probe_success> <expected alerts as JSON>: promtool's unit
# test of the rules, with the target's series held at the measured value for 20 minutes, read at 16
# minutes, past NixieTurnsFailing's 5 minute hold and NixieDegraded's 15 minute one
run_rule_test() {
  printf '%s' '{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"30s",
"input_series":[{"series":"probe_success{target=\"'"$2"'\"}","values":"'"$4"'x40"}],
"alert_rule_test":[{"eval_time":"16m","alertname":"'"$3"'","exp_alerts":'"$5"'}]}]}' \
    > "$1/config/test.json"
  run_promtool_test "$1/config" test.json
}

@test "it fires NixieTurnsFailing when the turns probe measures a failing body" {
  setup_test "$tree"

  run -0 run_rule_test "$tree" nixie-turns NixieTurnsFailing 0 '[{"exp_labels":{"severity":"critical","target":"nixie-turns"},
"exp_annotations":{"summary":"nixie'"'"'s turns keep failing, or '"$url"' does not report them passing."}}]'

  assert_output '  SUCCESS'
}

@test "it keeps NixieTurnsFailing quiet when the turns probe measures a clear body" {
  setup_test "$tree"

  run -0 run_rule_test "$tree" nixie-turns NixieTurnsFailing 1 '[]'

  assert_output '  SUCCESS'
}

@test "it fires NixieDegraded when the status probe measures a degraded body" {
  setup_test "$tree"

  run -0 run_rule_test "$tree" nixie-status NixieDegraded 0 '[{"exp_labels":{"severity":"warning","target":"nixie-status"},
"exp_annotations":{"summary":"nixie at '"$url"' reports degraded or unready, or does not answer; its body names the part."}}]'

  assert_output '  SUCCESS'
}

@test "it keeps NixieDegraded quiet when the status probe measures a ready body" {
  setup_test "$tree"

  run -0 run_rule_test "$tree" nixie-status NixieDegraded 1 '[]'

  assert_output '  SUCCESS'
}
