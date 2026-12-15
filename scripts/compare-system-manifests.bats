#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for compare-system-manifests.sh: it passes, with no output, two manifests that agree, and
# holds with exit 3, naming each differing line, when the kernel, the initrd, the kernel parameters,
# the huge page pool or a file that decides access differs, even when no unit restarts. It also holds
# a manifest it cannot compare: a missing or empty file, and one without the sshd, tailscaled or
# nftables unit. Each case writes both manifests, in the form host/read-system-manifest.sh prints,
# and runs the script under `env -i`.
#
#   bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/compare-system-manifests.sh"
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: the home and temp folders, and the running manifest every case compares
setup_test() {
  local tree="$1"
  mkdir -p "$tree/home" "$tree/tmp"
  cat > "$tree/running" << 'EOF'
kernel /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-linux-6.18/bzImage
initrd /nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-initrd/initrd
kernel-params init=/nix/store/cccc-nixos-system/init console=ttyS0
nr-hugepages 4096
file ssh/sshd_config 1111111111111111111111111111111111111111111111111111111111111111
unit sshd.service 2222222222222222222222222222222222222222222222222222222222222222
unit tailscaled.service 3333333333333333333333333333333333333333333333333333333333333333
unit nftables.service 4444444444444444444444444444444444444444444444444444444444444444
unit model-gateway.service 5555555555555555555555555555555555555555555555555555555555555555
EOF
}

# compare: the script on the case's two manifests
compare() {
  run --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" "$tree/running" "$tree/new"
}

@test "it passes with no output two manifests that agree" {
  setup_test "$tree"
  cp "$tree/running" "$tree/new"

  compare

  assert_success
  refute_output
  refute_stderr
}

@test "it passes manifests whose lines differ only in order" {
  setup_test "$tree"
  tac "$tree/running" > "$tree/new"

  compare

  assert_success
  refute_output
  refute_stderr
}

@test "it holds a new kernel" {
  setup_test "$tree"
  sed 's|linux-6.18|linux-6.19|' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr - << 'EOF'
held: the new system changes boot or access to the host (< running, > new):
  < kernel /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-linux-6.18/bzImage
  > kernel /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-linux-6.19/bzImage
EOF
}

@test "it holds a new initrd and new kernel parameters" {
  setup_test "$tree"
  sed -e 's|-initrd/initrd|-initrd2/initrd|' -e 's|console=ttyS0|console=ttyS1|' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  assert_stderr - << 'EOF'
held: the new system changes boot or access to the host (< running, > new):
  < initrd /nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-initrd/initrd
  > initrd /nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-initrd2/initrd
  < kernel-params init=/nix/store/cccc-nixos-system/init console=ttyS0
  > kernel-params init=/nix/store/cccc-nixos-system/init console=ttyS1
EOF
}

@test "it holds a changed huge page pool" {
  setup_test "$tree"
  sed 's|nr-hugepages 4096|nr-hugepages 8192|' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  assert_stderr - << 'EOF'
held: the new system changes boot or access to the host (< running, > new):
  < nr-hugepages 4096
  > nr-hugepages 8192
EOF
}

@test "it holds new nftables rules that reload in place" {
  setup_test "$tree"
  sed 's|^unit nftables.service 4444|unit nftables.service 9999|' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  assert_stderr - << 'EOF'
held: the new system changes boot or access to the host (< running, > new):
  < unit nftables.service 4444444444444444444444444444444444444444444444444444444444444444
  > unit nftables.service 9999444444444444444444444444444444444444444444444444444444444444
EOF
}

@test "it holds a changed sshd configuration and a changed tailscale unit" {
  setup_test "$tree"
  sed -e 's|^file ssh/sshd_config 1111|file ssh/sshd_config 8888|' -e 's|^unit tailscaled.service 3333|unit tailscaled.service 7777|' \
    "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  assert_stderr - << 'EOF'
held: the new system changes boot or access to the host (< running, > new):
  < file ssh/sshd_config 1111111111111111111111111111111111111111111111111111111111111111
  > file ssh/sshd_config 8888111111111111111111111111111111111111111111111111111111111111
  < unit tailscaled.service 3333333333333333333333333333333333333333333333333333333333333333
  > unit tailscaled.service 7777333333333333333333333333333333333333333333333333333333333333
EOF
}

@test "it holds a file that the new system adds beside the sshd configuration" {
  setup_test "$tree"
  {
    cat "$tree/running"
    echo 'file ssh/authorized_keys.d/root 6666666666666666666666666666666666666666666666666666666666666666'
  } > "$tree/new"

  compare

  assert_failure 3
  assert_stderr - << 'EOF'
held: the new system changes boot or access to the host (< running, > new):
  > file ssh/authorized_keys.d/root 6666666666666666666666666666666666666666666666666666666666666666
EOF
}

@test "it holds a change to any unit the manifest lists, as the manifest lists only access units" {
  setup_test "$tree"
  sed 's|^unit model-gateway.service 5555|unit model-gateway.service 0000|' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  assert_stderr - << 'EOF'
held: the new system changes boot or access to the host (< running, > new):
  < unit model-gateway.service 5555555555555555555555555555555555555555555555555555555555555555
  > unit model-gateway.service 0000555555555555555555555555555555555555555555555555555555555555
EOF
}

@test "it holds a manifest that lacks the sshd unit" {
  setup_test "$tree"
  grep -v '^unit sshd.service' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr "held: $tree/new has no \"unit sshd.service\" line, so the switch cannot compare the systems"
}

@test "it holds an empty manifest" {
  setup_test "$tree"
  : > "$tree/new"

  compare

  assert_failure 3
  assert_stderr "held: $tree/new holds no manifest, so the switch cannot compare the systems"
}

@test "it holds a manifest file that is missing" {
  setup_test "$tree"

  compare

  assert_failure 3
  assert_stderr "held: $tree/new holds no manifest, so the switch cannot compare the systems"
}

@test "it fails with a usage error when it gets one argument" {
  setup_test "$tree"

  run -2 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" "$tree/running"

  assert_stderr 'usage: compare-system-manifests.sh <running manifest> <new manifest>'
}
