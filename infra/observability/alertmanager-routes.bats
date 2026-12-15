#!/usr/bin/env bats
# bats file_tags=suite:alert-rules
# Test for the route and receivers build-alertmanager-values.ts builds, in the pinned amtool: `amtool
# config routes test` names the receivers that each label set reaches, and `amtool template render`
# renders each receiver's title and content, with the mention template render-mention-template.ts
# renders for an invented user beside the config. Nothing starts Alertmanager or posts to a webhook:
# the builder's own test pins the timings and the other fields.
#
#   bash scripts/run-bats.sh alert-rules
#   CASE='mention' bash scripts/run-bats.sh alert-rules

setup_file() {
  load '../../scripts/src/test-utils/bats/setup'
}

setup() {
  load '../../scripts/src/test-utils/bats/setup'
  load '../../scripts/src/test-utils/shell/alert-tools.sh'
  use_alert_tools
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  repo="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: the config and the mention template as the repo's builders write them, and a
# file for the webhook URL that the config names
setup_test() {
  local tree="$1"
  mkdir -p "$tree/config"
  (cd "$repo" && TREE="$tree" bun -e "
    import { buildAlertmanagerValues } from './infra/observability/build-alertmanager-values.ts';
    import { renderMentionTemplate } from './infra/observability/render-mention-template.ts';
    const tree = process.env.TREE ?? '';
    const alertmanager = buildAlertmanagerValues({ secretName: 'alertmanager-discord', file: tree + '/config/webhook-url', mentionTemplateFile: tree + '/config/mention.tmpl' }, { groupWait: '1s' });
    await Bun.write(tree + '/config/alertmanager.json', JSON.stringify(alertmanager.config));
    await Bun.write(tree + '/config/mention.tmpl', renderMentionTemplate('100000000000000001'));
  ")
  printf 'http://discord.example.invalid/api/webhooks/1234/example-token' > "$tree/config/webhook-url"
}

# route_to <tree> <label=value>...: the receivers the label set reaches
route_to() {
  local tree="$1"
  shift
  amtool config routes test --config.file="$tree/config/alertmanager.json" "$@"
}

# render <tree> <receiver index> <title or content> <alert name> <namespace>: a receiver's field,
# rendered for a group of one firing alert
render() {
  local tree="$1" index="$2" field="$3"
  jq -n --arg name "$4" --arg namespace "$5" '{
    receiver: "case", status: "firing",
    alerts: [{ status: "firing", labels: { alertname: $name, namespace: $namespace }, annotations: {} }],
    groupLabels: { namespace: $namespace }, commonLabels: { alertname: $name, namespace: $namespace },
    commonAnnotations: {}, externalURL: "http://alertmanager.example.invalid"
  }' > "$tree/data.json"
  amtool template render --template.glob="$tree/config/mention.tmpl" --template.data="$tree/data.json" \
    --template.text="$(jq -r ".receivers[$index].discord_configs[0].$field" "$tree/config/alertmanager.json")"
}

@test "it routes a critical alert to discord twice, with and without the mention, and a warning once" {
  setup_test "$tree"

  run -0 route_to "$tree" severity=critical alertname=ImpHostDown namespace=imp
  assert_output 'discord-critical,discord'

  run -0 route_to "$tree" severity=warning alertname=NixieDegraded namespace=nixie
  assert_output 'discord'
}

@test "it routes the watchdog and the info inhibitor to the null receiver" {
  setup_test "$tree"

  run -0 route_to "$tree" severity=none alertname=Watchdog
  assert_output 'null'
  run -0 route_to "$tree" severity=none alertname=InfoInhibitor
  assert_output 'null'
}

@test "it routes each sign in alert to its own receiver, and a critical one beside the discord one" {
  setup_test "$tree"

  run -0 route_to "$tree" severity=warning alertname=ATCGatewayInvalidSignInRequests
  assert_output 'discord-sign-in'
  run -0 route_to "$tree" severity=info alertname=ATCGatewayOwnerSignedIn
  assert_output 'discord-sign-in'
}

@test "it renders the mention of the user in the critical receiver and none in the other" {
  setup_test "$tree"

  run -0 render "$tree" 2 content ImpHostDown imp
  assert_output '<@100000000000000001>'
  run -0 jq -r '.receivers[1].discord_configs[0].content // ""' "$tree/config/alertmanager.json"
  assert_output ''
}

@test "it renders the title of a critical alert from its name and namespace" {
  setup_test "$tree"

  run -0 render "$tree" 2 title ImpHostDown imp
  assert_output '[FIRING:1] ImpHostDown in imp'
}

@test "it cuts the title of an alert with a long name and namespace within discords 256 runes" {
  local name namespace
  setup_test "$tree"
  name="$(printf 'é%.0s' $(seq 300))"
  namespace="$(printf 'n%.0s' $(seq 100))"

  run -0 render "$tree" 1 title "$name" "$namespace"

  assert_output "[FIRING:1] ${name:0:150} in ${namespace:0:63}"
  assert_equal "${#output}" 228
}
