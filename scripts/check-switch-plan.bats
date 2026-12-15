#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for check-switch-plan.sh: it passes, with no output, a dry-activate whose stop, restart and
# reload lists hold only allowlisted units or none, and holds with exit 3 one that would stop,
# restart or reload any other unit (k3s, a mount, sshd, tailscaled, the firewall and impd among
# them), restart systemd or stop a swap device. It also holds a plan it cannot read: no activate
# line, no end line from its caller, a "would" line it does not know, a unit list with an empty
# name, or an activate line or a kind of unit list that appears twice. Each case writes the dry-activate text inline, in switch-to-configuration-ng's line forms
# (create-stub-nixos-ssh.sh records their source), and runs the script under `env -i`.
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
would start the following units: model-gateway.service
dry-activate exited 0
EOF

  refute_output
  refute_stderr
}

@test "it passes a plan that changes no unit" {
  setup_test "$tree"

  run -0 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would activate the configuration...
dry-activate exited 0
EOF

  refute_output
  refute_stderr
}

@test "it never counts a unit on a start or would-not-stop line, or a line that is no plan line" {
  setup_test "$tree"

  run -0 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
Not checking switch inhibitors (action = dry-activate)
would NOT stop the following changed units: k3s.service
would activate the configuration...
setting up /etc...
WARN: restarting or reloading systemd units from the activation script is deprecated and will be removed in NixOS 26.11.
would start the following units: tailscaled.service, var-lib-new.mount
dry-activate exited 0
EOF

  refute_output
  refute_stderr
}

@test "it holds a plan that would reload a unit outside the allowlist" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would activate the configuration...
would reload the following units: dbus.service, model-gateway.service, var-lib-rancher.mount
dry-activate exited 0
EOF

  refute_output
  assert_stderr - << 'EOF'
held: the activation would stop, restart or reload a unit outside the allowlist, which can interrupt what the owner must see:
  dbus.service (would reload the following units: dbus.service, model-gateway.service, var-lib-rancher.mount)
  var-lib-rancher.mount (would reload the following units: dbus.service, model-gateway.service, var-lib-rancher.mount)
EOF
}

@test "it holds a plan that would stop k3s and the mounts it needs" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would stop the following units: k3s.service, model-gateway.service, var-lib-rancher.mount
would activate the configuration...
dry-activate exited 0
EOF

  refute_output
  assert_stderr - << 'EOF'
held: the activation would stop, restart or reload a unit outside the allowlist, which can interrupt what the owner must see:
  k3s.service (would stop the following units: k3s.service, model-gateway.service, var-lib-rancher.mount)
  var-lib-rancher.mount (would stop the following units: k3s.service, model-gateway.service, var-lib-rancher.mount)
EOF
}

@test "it holds a plan that would restart sshd, tailscaled, the firewall or impd" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would activate the configuration...
would restart the following units: nftables.service, podman-imp-host.service, sshd.service, tailscaled.service
dry-activate exited 0
EOF

  refute_output
  assert_stderr - << 'EOF'
held: the activation would stop, restart or reload a unit outside the allowlist, which can interrupt what the owner must see:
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
dry-activate exited 0
EOF

  refute_output
  assert_stderr - << 'EOF'
held: the activation would stop, restart or reload a unit outside the allowlist, which can interrupt what the owner must see:
  not-model-gateway.service (would restart the following units: not-model-gateway.service)
EOF
}

@test "it holds a plan that would restart systemd" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would activate the configuration...
would restart systemd
dry-activate exited 0
EOF

  refute_output
  assert_stderr 'held: the activation would restart systemd, which re-executes the service manager of every unit'
}

@test "it holds a plan that would stop a swap device" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would stop swap device: /dev/vda3
would activate the configuration...
dry-activate exited 0
EOF

  refute_output
  assert_stderr 'held: the activation would stop a swap device: /dev/vda3'
}

@test "it holds a would line it does not know" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would activate the configuration...
would restart the following user units: pipewire.service
dry-activate exited 0
EOF

  refute_output
  assert_stderr 'held: the dry-activate output has a line the check does not know, so the plan cannot be read: would restart the following user units: pipewire.service'
}

@test "it holds a list line that names no unit" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would activate the configuration...
would restart the following units:
would reload the following units: dbus.service, , model-gateway.service
dry-activate exited 0
EOF

  refute_output
  assert_stderr - << 'EOF'
held: the dry-activate output has a unit list with an empty name, so the plan cannot be read: would restart the following units:
held: the dry-activate output has a unit list with an empty name, so the plan cannot be read: would reload the following units: dbus.service, , model-gateway.service
EOF
}

@test "it holds a list with an empty name at its end or between names" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would activate the configuration...
would start the following units: model-gateway.service,
would stop the following units: ,model-gateway.service
would restart the following units: model-gateway.service,  model-gateway.service
dry-activate exited 0
EOF

  refute_output
  assert_stderr - << 'EOF'
held: the dry-activate output has a unit list with an empty name, so the plan cannot be read: would start the following units: model-gateway.service,
held: the dry-activate output has a unit list with an empty name, so the plan cannot be read: would stop the following units: ,model-gateway.service
held: the dry-activate output has a unit list with an empty name, so the plan cannot be read: would restart the following units: model-gateway.service,  model-gateway.service
EOF
}

@test "it holds a list that names one unit twice" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would activate the configuration...
would restart the following units: model-gateway.service, model-gateway.service
dry-activate exited 0
EOF

  refute_output
  assert_stderr 'held: the dry-activate output has a unit list that names a unit twice, so the plan cannot be read: would restart the following units: model-gateway.service, model-gateway.service'
}

@test "it holds a plan with the activate line twice" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would activate the configuration...
would activate the configuration...
dry-activate exited 0
EOF

  refute_output
  assert_stderr 'held: the dry-activate output has a line it prints once more than once, so the plan cannot be read: would activate the configuration...'
}

@test "it holds a plan with a unit list of the same kind twice" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would stop the following units: model-gateway.service
would activate the configuration...
would stop the following units: model-gateway.service
dry-activate exited 0
EOF

  refute_output
  assert_stderr 'held: the dry-activate output has a line it prints once more than once, so the plan cannot be read: would stop the following units: model-gateway.service'
}

@test "it holds a plan with no activate line" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" << 'EOF'
would stop the following units: model-gateway.service
dry-activate exited 0
EOF

  refute_output
  assert_stderr 'held: the dry-activate output has no "would activate the configuration..." line, so the plan cannot be read'
}

@test "it holds a plan that does not end with its caller's end line, which can be cut short" {
  setup_test "$tree"

  run -3 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" <<< 'would activate the configuration...'

  refute_output
  assert_stderr 'held: the dry-activate output does not end with "dry-activate exited 0", which its caller adds once dry-activate exits 0, so the plan may be cut short'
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
  assert_stderr 'usage: check-switch-plan.sh < <dry-activate output, then "dry-activate exited 0">'
}
