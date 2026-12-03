#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for install-alert-tools.sh: it fails before it extracts anything when a download does not
# match its pinned SHA-256 or cannot be fetched, and it links the tools a cache already holds with
# no download. curl is a stand-in that serves the case's own files and logs its arguments, so no
# case reaches GitHub. Each case runs the script under `env -i` and compares its whole stdout,
# stderr and call log. The pinned checksums and the real extraction run in CI's check:alerts.
#
#   bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/install-alert-tools.sh"
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: a curl stand-in that logs its arguments and writes the content the case put in
# <tree>/served to the file named by -o, or fails with exit 22 when there is none
setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp" "$tree/cache"
  : > "$tree/calls"
  cat > "$tree/bin/curl" << 'EOF'
#!/bin/bash
printf '%s\n' "$*" >> "$STUB_TREE/calls"
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then out="$2"; fi
  shift
done
[ -f "$STUB_TREE/served" ] || exit 22
cp "$STUB_TREE/served" "$out"
EOF
  chmod +x "$tree/bin/curl"
}

@test "it refuses a download that does not match its pinned checksum" {
  setup_test "$tree"
  echo not-a-release > "$tree/served"

  run -1 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" \
    STUB_TREE="$tree" ALERT_TOOLS_DIR="$tree/cache" bash "$script"

  refute_output
  assert_stderr 'install-alert-tools: https://github.com/prometheus/prometheus/releases/download/v3.15.0/prometheus-3.15.0.linux-amd64.tar.gz does not match its pinned SHA-256'
  assert_equal "$(ls "$tree/cache")" bin
  assert_equal "$(ls "$tree/cache/bin" | wc -l)" 0
}

@test "it fails when a download fails" {
  setup_test "$tree"

  run -22 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" \
    STUB_TREE="$tree" ALERT_TOOLS_DIR="$tree/cache" bash "$script"

  refute_output
  assert_equal "$(grep -c . "$tree/calls")" 1
}

@test "it links the tools a cache holds without a download" {
  local tool
  setup_test "$tree"
  mkdir -p "$tree/cache/prometheus-3.15.0" "$tree/cache/alertmanager-0.34.1" "$tree/cache/helm-3.19.0"
  touch "$tree/cache/prometheus-3.15.0/promtool" "$tree/cache/alertmanager-0.34.1/amtool" "$tree/cache/helm-3.19.0/helm"

  run -0 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" \
    STUB_TREE="$tree" ALERT_TOOLS_DIR="$tree/cache" bash "$script"

  refute_output
  refute_stderr
  run -0 diff /dev/null "$tree/calls"
  for tool in promtool:prometheus-3.15.0 amtool:alertmanager-0.34.1 helm:helm-3.19.0; do
    assert_equal "$(readlink "$tree/cache/bin/${tool%%:*}")" "$tree/cache/${tool##*:}/${tool%%:*}"
  done
}
