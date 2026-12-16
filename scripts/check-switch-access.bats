#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for check-switch-access.sh: it passes, with no output, when ssh reaches the host and runs
# `true`, and holds with exit 3, naming what ssh said and the owner's set-up, when ssh fails. The
# ssh stand-in logs its argv (scripts/src/test-utils/shell/create-stub-nixos-ssh.sh), so no call
# reaches the host or the tailnet, and each case runs the script under `env -i`.
#
#   bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  load 'src/test-utils/shell/create-stub-nixos-ssh.sh'
  load 'src/test-utils/shell/create-stub-remote-tools.sh'
  load 'src/test-utils/shell/require-remote-tool-stubs.sh'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/check-switch-access.sh"
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: the ssh stand-in and fail-closed stand-ins for the other remote tools, checked
# so no call can reach a real one
setup_test() {
  local tree="$1"
  mkdir -p "$tree/bin" "$tree/home" "$tree/tmp"
  : > "$tree/calls"
  create_stub_nixos_ssh "$tree/bin"
  create_stub_remote_tools "$tree/bin" "$tree/calls" scp sftp rsync tailscale
  require_remote_tool_stubs "$tree/bin"
}

@test "it passes with no output when ssh reaches the host" {
  setup_test "$tree"

  run -0 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" bash "$script"

  refute_output
  refute_stderr
  run -0 diff - "$tree/calls" << 'EOF'
["ssh","-o","BatchMode=yes","root@geoffcloud","true"]
EOF
}

@test "it tells ssh to learn the host's key on first use" {
  setup_test "$tree"

  run -0 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" bash "$script"

  refute_output
  refute_stderr
  run -0 diff - "$tree/home/.ssh/config" <<< 'StrictHostKeyChecking accept-new'
}

@test "it reaches the host that GEOFFCLOUD_HOST names" {
  setup_test "$tree"

  run -0 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    GEOFFCLOUD_HOST=root@other.test bash "$script"

  refute_output
  refute_stderr
  run -0 diff - "$tree/calls" << 'EOF'
["ssh","-o","BatchMode=yes","root@other.test","true"]
EOF
}

@test "it holds and names the owner's set-up when ssh is refused" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" \
    STUB_ACCESS_DENIED=1 bash "$script"

  refute_output
  assert_stderr 'held: the job cannot ssh to root@geoffcloud (exit 255; ssh said: root@geoffcloud: Permission denied (publickey).). Finish the host-switch identity set-up in docs/runbooks/prod-apply.md#set-up-the-host-switch-identity, then rerun the job.'
  run -0 diff - "$tree/calls" << 'EOF'
["ssh","-o","BatchMode=yes","root@geoffcloud","true"]
EOF
}

@test "it fails with a usage error when it gets an argument" {
  setup_test "$tree"

  run -2 --separate-stderr env -i PATH="$tree/bin:/usr/bin:/bin" HOME="$tree/home" TMPDIR="$tree/tmp" STUB_LOG="$tree/calls" bash "$script" extra

  refute_output
  assert_stderr 'usage: check-switch-access.sh'
  run -0 diff /dev/null "$tree/calls"
}
