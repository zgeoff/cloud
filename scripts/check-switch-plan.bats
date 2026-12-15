#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for check-switch-plan.sh: it passes, with no output, a dry-activate whose stop and restart
# lists hold only allowlisted units or none, holds one that would stop or restart any other unit
# (k3s, a mount k3s needs, sshd, tailscaled, the firewall and impd among them) with exit 3, and holds
# a plan it cannot read. Each case writes the dry-activate text inline, in switch-to-configuration-ng's
# line forms (create-stub-nixos-ssh.sh records their source), and runs the script under `env -i`.
#
#   bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/check-switch-plan.sh"
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: the home and temp folders the cases run with
setup_test() {
  local tree="$1"
  mkdir -p "$tree/home" "$tree/tmp"
}

@test "it passes with no output a plan that restarts only the model gateway" {
  setup_test "$tree"

  run -0 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would stop the following units: model-gateway.service
would activate the configuration...
would reload the following units: dbus.service
would start the following units: model-gateway.service
EOF

  refute_output
  refute_stderr
}

@test "it passes a plan that changes no unit" {
  setup_test "$tree"

  run -0 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" <<< 'would activate the configuration...'

  refute_output
  refute_stderr
}

@test "it never counts a unit on a start, reload or would-not-stop line" {
  setup_test "$tree"

  run -0 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would NOT stop the following units: k3s.service
would activate the configuration...
would reload the following units: nftables.service, sshd.service
would start the following units: tailscaled.service, preview.service
EOF

  refute_output
  refute_stderr
}

@test "it holds a plan that would stop k3s and the mounts it needs" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would stop the following units: k3s.service, model-gateway.service, var-lib-rancher.mount
would activate the configuration...
EOF

  refute_output
  assert_stderr - << 'EOF'
held: the activation would stop or restart a unit outside the allowlist, which can interrupt what the owner must see:
  k3s.service (would stop the following units: k3s.service, model-gateway.service, var-lib-rancher.mount)
  var-lib-rancher.mount (would stop the following units: k3s.service, model-gateway.service, var-lib-rancher.mount)
EOF
}

@test "it holds a plan that would restart sshd, tailscaled, the firewall or impd" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would activate the configuration...
would restart the following units: nftables.service, podman-imp-host.service, sshd.service, tailscaled.service
EOF

  refute_output
  assert_stderr - << 'EOF'
held: the activation would stop or restart a unit outside the allowlist, which can interrupt what the owner must see:
  nftables.service (would restart the following units: nftables.service, podman-imp-host.service, sshd.service, tailscaled.service)
  podman-imp-host.service (would restart the following units: nftables.service, podman-imp-host.service, sshd.service, tailscaled.service)
  sshd.service (would restart the following units: nftables.service, podman-imp-host.service, sshd.service, tailscaled.service)
  tailscaled.service (would restart the following units: nftables.service, podman-imp-host.service, sshd.service, tailscaled.service)
EOF
}

@test "it holds a unit whose name only ends like an allowlisted one" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would restart the following units: not-model-gateway.service
would activate the configuration...
EOF

  refute_output
  assert_stderr - << 'EOF'
held: the activation would stop or restart a unit outside the allowlist, which can interrupt what the owner must see:
  not-model-gateway.service (would restart the following units: not-model-gateway.service)
EOF
}

@test "it holds a plan with no activate line" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would stop the following units: model-gateway.service
EOF

  refute_output
  assert_stderr 'held: the dry-activate output has no "would activate the configuration..." line, so the plan cannot be read'
}

@test "it holds an empty plan" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" < /dev/null

  refute_output
  assert_stderr 'held: the dry-activate output has no "would activate the configuration..." line, so the plan cannot be read'
}

@test "it fails with a usage error when it gets an argument" {
  setup_test "$tree"

  run -2 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" extra < /dev/null

  refute_output
  assert_stderr 'usage: check-switch-plan.sh < <dry-activate output>'
}
