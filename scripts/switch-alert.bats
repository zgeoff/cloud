#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for nixos/modules/switch-alert.sh, the body of the host's alert unit for a failed switch
# activation: it reads the webhook from the credentials file that systemd loads, posts the JSON body
# that names the host and the last commit the host recorded, and fails with curl's status when the
# webhook refuses the post or before curl runs when the credentials hold no webhook. The post goes
# to the webhook stand-in (scripts/src/test-utils/shell/create-stub-webhook-curl.sh), so no case
# reaches Discord. Each case runs the script under `env -i` with the unit's environment.
#
#   bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  load 'src/test-utils/shell/create-stub-webhook-curl.sh'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/../nixos/modules/switch-alert.sh"
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: the webhook stand-in, the credentials directory systemd would make with the
# credential "alert", and the state directory with two recorded switches
setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp" "$tree/credentials" "$tree/state"
  : > "$tree/calls"
  create_stub_webhook_curl "$tree/bin"
  printf '# alerts\nALERT_WEBHOOK_URL=https://discord.example/api/webhooks/1/secret\n' > "$tree/credentials/alert"
  printf 'aaaa /nix/store/old\nbbbb /nix/store/new\n' > "$tree/state/switches"
}

# run_script: the script as the unit runs it
run_script() {
  run --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_TREE="$tree" \
    CREDENTIALS_DIRECTORY="$tree/credentials" STATE_DIR="$tree/state" HOST_NAME=geoffcloud bash "$script"
}

@test "it posts that the activation failed with the last commit the host recorded" {
  setup_test "$tree"

  run_script

  assert_success
  refute_output
  refute_stderr
  run -0 diff - "$tree/calls" << 'EOF'
["curl","-fsS","--config","<config>","-H","Content-Type: application/json","--data","@-"]
EOF
  run -0 diff - "$tree/webhook-url" <<< 'https://discord.example/api/webhooks/1/secret'
  run -0 diff - "$tree/webhook-body" << 'EOF'
{
  "content": "The host switch's activation failed on geoffcloud (last commit recorded: bbbb). Read journalctl -u switch-geoffcloud -b, then follow docs/runbooks/host-switches.md#recover-a-failed-switch."
}
EOF
}

@test "it posts with no commit when the host recorded none" {
  setup_test "$tree"
  rm "$tree/state/switches"

  run_script

  assert_success
  run -0 grep -c 'last commit recorded: none' "$tree/webhook-body"
}

@test "it fails with curl's status when the webhook refuses the post" {
  setup_test "$tree"

  run --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_TREE="$tree" \
    CREDENTIALS_DIRECTORY="$tree/credentials" STATE_DIR="$tree/state" HOST_NAME=geoffcloud STUB_WEBHOOK_STATUS=404 bash "$script"

  assert_failure 22
  refute_output
  assert_stderr 'curl: (22) The requested URL returned error: 404'
}

@test "it fails before curl runs when the credentials hold no webhook" {
  setup_test "$tree"
  echo '# no webhook' > "$tree/credentials/alert"

  run_script

  assert_failure 1
  refute_output
  assert_stderr 'switch-alert: the credentials file holds no ALERT_WEBHOOK_URL'
  run -0 diff /dev/null "$tree/calls"
}
