#!/usr/bin/env bats
# bats file_tags=suite:alert-rules
# Test for the atc sign-in rules in promtool: it tests the rules build-atc-sign-in-rules.ts builds
# against series shaped like the counters the Alloy pipeline of build-atc-security-pipeline.ts
# exports. Each case compares promtool's whole output and exit status. The pipeline's Alloy run and
# the route that delivers the alerts are not run here: the pipeline's own test pins its config, and
# alertmanager-routes.bats tests the route with amtool.
#
#   bash scripts/run-bats.sh alert-rules
#   CASE='burst' bash scripts/run-bats.sh alert-rules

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
}

# setup_test <tree>: the rules as the repo's builder writes them
setup_test() {
  local tree="$1"
  mkdir -p "$tree/config"
  (cd "$repo" && TREE="$tree" bun -e "
    import { buildATCSignInRules } from './infra/observability/build-atc-sign-in-rules.ts';
    const tree = process.env.TREE ?? '';
    await Bun.write(tree + '/config/rules.json', JSON.stringify({ groups: [buildATCSignInRules()] }));
  ")
}

teardown() {
  stop_timeout_watchdog
}

@test "it sums a burst of invalid requests into one alert per reason and route with its count" {
  setup_test "$tree"
  cat > "$tree/config/test.json" << 'EOF'
{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"30s",
"input_series":[
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"authorize_invalid\",method=\"none\",outcome=\"rejected\",reason=\"bad_host\",route=\"/mcp\"}","values":"0 0 0 0 0 0 0 0 0 0 0 0 20 140 380 400 400 400 400 400 400"},
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"authorize_invalid\",method=\"none\",outcome=\"rejected\",reason=\"invalid_client\",route=\"/oauth2/authorize\"}","values":"0 0 0 0 0 0 0 0 0 0 0 0 0 100 100 100 100 100 100 100 100"}],
"alert_rule_test":[{"eval_time":"7m30s","alertname":"ATCGatewayInvalidSignInRequests","exp_alerts":[
{"exp_labels":{"severity":"warning","reason":"bad_host","route":"/mcp"},
"exp_annotations":{"summary":"The atc gateway rejected 400 invalid request(s), bad_host on /mcp, in the last 5m."}},
{"exp_labels":{"severity":"warning","reason":"invalid_client","route":"/oauth2/authorize"},
"exp_annotations":{"summary":"The atc gateway rejected 100 invalid request(s), invalid_client on /oauth2/authorize, in the last 5m."}}]}]}]}
EOF

  run -0 run_promtool_test "$tree/config" test.json

  assert_output '  SUCCESS'
}

@test "it keeps an accepted start and a successful sign in in separate alerts" {
  setup_test "$tree"
  cat > "$tree/config/test.json" << 'EOF'
{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"30s",
"input_series":[
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"authorize_started\",method=\"none\",outcome=\"accepted\",reason=\"none\",route=\"/oauth2/authorize\"}","values":"0 0 0 0 0 0 0 0 0 0 0 0 2 2 2 2 2 2 2 2 2"},
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"owner_auth\",method=\"passkey\",outcome=\"succeeded\",reason=\"none\",route=\"/login\"}","values":"0 0 0 0 0 0 0 0 0 0 0 0 0 1 1 1 1 1 1 1 1"}],
"alert_rule_test":[
{"eval_time":"7m30s","alertname":"ATCGatewaySignInStarted","exp_alerts":[
{"exp_labels":{"severity":"notice","route":"/oauth2/authorize"},
"exp_annotations":{"summary":"The atc gateway accepted 2 sign-in start(s) in the last 5m."}}]},
{"eval_time":"7m30s","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[
{"exp_labels":{"severity":"notice","method":"passkey","route":"/login"},
"exp_annotations":{"summary":"The owner signed in to the atc gateway 1 time(s) by passkey in the last 5m."}}]}]}]}
EOF

  run -0 run_promtool_test "$tree/config" test.json

  assert_output '  SUCCESS'
}

@test "it fires on the first event of a new series or after alloy restarts and clears a window after the last" {
  setup_test "$tree"
  # the sign-in series appears at 1m holding its first event; the consent series drops from 7 to 1
  # when Alloy restarts at 9m, with one consent since
  cat > "$tree/config/test.json" << 'EOF'
{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"30s",
"input_series":[
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"owner_auth\",method=\"passkey\",outcome=\"succeeded\",reason=\"none\",route=\"/login\"}","values":"_ _ 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1"},
{"series":"loki_process_custom_atc_security_events_total{component_id=\"loki.process.atc_security\",component_path=\"/\",kind=\"consent\",method=\"none\",outcome=\"allowed\",reason=\"none\",route=\"/consent\"}","values":"7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 7 1 1 1"}],
"alert_rule_test":[
{"eval_time":"1m","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[
{"exp_labels":{"severity":"notice","method":"passkey","route":"/login"},
"exp_annotations":{"summary":"The owner signed in to the atc gateway 1 time(s) by passkey in the last 5m."}}]},
{"eval_time":"6m30s","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[]},
{"eval_time":"8m","alertname":"ATCGatewayConsentAllowed","exp_alerts":[]},
{"eval_time":"9m30s","alertname":"ATCGatewayConsentAllowed","exp_alerts":[
{"exp_labels":{"severity":"notice"},
"exp_annotations":{"summary":"The owner allowed 1 client consent(s) at the atc gateway in the last 5m."}}]}]}]}
EOF

  run -0 run_promtool_test "$tree/config" test.json

  assert_output '  SUCCESS'
}

@test "it fires on an event after alloy restarts and restores the counter at its old value" {
  setup_test "$tree"
  # one sign-in at 1m, whose alert clears; Alloy is down from 10m and starts again at 11m, a new
  # process, and counts one new sign-in, so the counter reads 1 on both sides of the restart
  cat > "$tree/config/test.json" << 'EOF'
{"rule_files":["rules.json"],"evaluation_interval":"30s","tests":[{"interval":"30s",
"input_series":[
{"series":"loki_process_custom_atc_security_events_total{instance=\"alloy:12345\",kind=\"owner_auth\",method=\"passkey\",outcome=\"succeeded\",reason=\"none\",route=\"/login\"}","values":"_ _ 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 _ _ 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1"},
{"series":"process_start_time_seconds{instance=\"alloy:12345\"}","values":"100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 100 _ _ 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700 700"}],
"alert_rule_test":[
{"eval_time":"7m30s","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[]},
{"eval_time":"11m30s","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[
{"exp_labels":{"severity":"notice","method":"passkey","route":"/login"},
"exp_annotations":{"summary":"The owner signed in to the atc gateway 1 time(s) by passkey in the last 5m."}}]},
{"eval_time":"17m","alertname":"ATCGatewayOwnerSignedIn","exp_alerts":[]}]}]}
EOF

  run -0 run_promtool_test "$tree/config" test.json

  assert_output '  SUCCESS'
}

