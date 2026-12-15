#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for compare-system-manifests.sh: it passes, with no output, two manifests that agree, and
# holds with exit 3, naming each differing line, when the kernel, the initrd, the kernel parameters,
# the huge page pool, the bootloader installer, the activation script, the mount table or a file
# that decides access differs, even when no unit restarts. It also holds a manifest it cannot
# compare: a missing, empty or unreadable file, one without a required line, one whose required
# value is empty, and one with a line of no known form. Each case writes both manifests, in the
# form host/read-system-manifest.sh prints, and runs the script under `env -i`; the unreadable case
# runs it through run_with_file_modes, so the mode binds root too.
#
#   bash scripts/run-bats.sh

setup_file() {
  load 'src/test-utils/bats/setup'
}

setup() {
  load 'src/test-utils/bats/setup'
  load 'src/test-utils/shell/run-with-file-modes.sh'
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
bootloader /nix/store/dddddddddddddddddddddddddddddddd-install-systemd-boot.sh
activate eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
file fstab ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff
file ssh/sshd_config 1111111111111111111111111111111111111111111111111111111111111111
unit sshd.service 2222222222222222222222222222222222222222222222222222222222222222
unit tailscaled.service 3333333333333333333333333333333333333333333333333333333333333333
unit nftables.service 4444444444444444444444444444444444444444444444444444444444444444
unit var-lib-rancher.mount 5555555555555555555555555555555555555555555555555555555555555555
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

@test "it passes two systems that set no huge page pool" {
  setup_test "$tree"
  sed -i 's|^nr-hugepages 4096$|nr-hugepages none|' "$tree/running"
  cp "$tree/running" "$tree/new"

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
held: the new system changes boot, storage or access on the host (< running, > new):
  < kernel /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-linux-6.18/bzImage
  > kernel /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-linux-6.19/bzImage
EOF
}

@test "it holds a new initrd and new kernel parameters" {
  setup_test "$tree"
  sed -e 's|-initrd/initrd|-initrd2/initrd|' -e 's|console=ttyS0|console=ttyS1|' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr - << 'EOF'
held: the new system changes boot, storage or access on the host (< running, > new):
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
  refute_output
  assert_stderr - << 'EOF'
held: the new system changes boot, storage or access on the host (< running, > new):
  < nr-hugepages 4096
  > nr-hugepages 8192
EOF
}

@test "it holds a new bootloader installer, as for a moved EFI mount point" {
  setup_test "$tree"
  sed 's|dddddddddddddddddddddddddddddddd-install|9999999999999999999999999999999d-install|' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr - << 'EOF'
held: the new system changes boot, storage or access on the host (< running, > new):
  < bootloader /nix/store/dddddddddddddddddddddddddddddddd-install-systemd-boot.sh
  > bootloader /nix/store/9999999999999999999999999999999d-install-systemd-boot.sh
EOF
}

@test "it holds a changed activation script" {
  setup_test "$tree"
  sed 's|^activate eeee|activate 0000|' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr - << 'EOF'
held: the new system changes boot, storage or access on the host (< running, > new):
  < activate eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
  > activate 0000eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
EOF
}

@test "it holds a changed mount table and a changed mount unit" {
  setup_test "$tree"
  sed -e 's|^file fstab ffff|file fstab 0000|' -e 's|^unit var-lib-rancher.mount 5555|unit var-lib-rancher.mount 0000|' \
    "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr - << 'EOF'
held: the new system changes boot, storage or access on the host (< running, > new):
  < file fstab ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff
  > file fstab 0000ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff
  < unit var-lib-rancher.mount 5555555555555555555555555555555555555555555555555555555555555555
  > unit var-lib-rancher.mount 0000555555555555555555555555555555555555555555555555555555555555
EOF
}

@test "it holds new nftables rules that reload in place" {
  setup_test "$tree"
  sed 's|^unit nftables.service 4444|unit nftables.service 9999|' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr - << 'EOF'
held: the new system changes boot, storage or access on the host (< running, > new):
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
  refute_output
  assert_stderr - << 'EOF'
held: the new system changes boot, storage or access on the host (< running, > new):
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
  refute_output
  assert_stderr - << 'EOF'
held: the new system changes boot, storage or access on the host (< running, > new):
  > file ssh/authorized_keys.d/root 6666666666666666666666666666666666666666666666666666666666666666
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

@test "it holds a manifest that lacks the mount table" {
  setup_test "$tree"
  grep -v '^file fstab' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr "held: $tree/new has no \"file fstab\" line, so the switch cannot compare the systems"
}

@test "it holds two manifests that both carry an empty kernel" {
  setup_test "$tree"
  sed -i 's|^kernel .*|kernel |' "$tree/running"
  cp "$tree/running" "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr "held: $tree/running has a line of no form the switch knows, so it cannot compare the systems: \"kernel \""
}

@test "it holds a hash that is not a sha256" {
  setup_test "$tree"
  sed 's|^unit sshd.service .*|unit sshd.service 2222|' "$tree/running" > "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr "held: $tree/new has a line of no form the switch knows, so it cannot compare the systems: \"unit sshd.service 2222\""
}

@test "it holds a manifest that names the kernel twice" {
  setup_test "$tree"
  {
    cat "$tree/running"
    echo 'kernel /nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-linux-6.19/bzImage'
  } > "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr "held: $tree/new has 2 \"kernel\" lines, not one, so the switch cannot compare the systems"
}

@test "it holds two equal manifests that both name the sshd unit twice" {
  setup_test "$tree"
  echo 'unit sshd.service 6666666666666666666666666666666666666666666666666666666666666666' >> "$tree/running"
  cp "$tree/running" "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr "held: $tree/running has 2 \"unit sshd.service\" lines, not one, so the switch cannot compare the systems"
}

@test "it holds a manifest that repeats a file line" {
  setup_test "$tree"
  cp "$tree/running" "$tree/new"
  echo 'file ssh/sshd_config 1111111111111111111111111111111111111111111111111111111111111111' >> "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr "held: $tree/new has 2 \"file ssh/sshd_config\" lines, not one, so the switch cannot compare the systems"
}

@test "it holds an empty manifest" {
  setup_test "$tree"
  : > "$tree/new"

  compare

  assert_failure 3
  refute_output
  assert_stderr "held: $tree/new holds no manifest, so the switch cannot compare the systems"
}

@test "it holds a manifest file that is missing" {
  setup_test "$tree"

  compare

  assert_failure 3
  refute_output
  assert_stderr "held: $tree/new holds no manifest, so the switch cannot compare the systems"
}

@test "it holds a manifest file it cannot read" {
  setup_test "$tree"
  cp "$tree/running" "$tree/new"
  chmod 000 "$tree/new"

  run --separate-stderr run_with_file_modes env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" \
    bash "$script" "$tree/running" "$tree/new"

  assert_failure 3
  refute_output
  assert_stderr - << EOF
cat: $tree/new: Permission denied
held: $tree/new cannot be read, so the switch cannot compare the systems
EOF
}

@test "it fails with a usage error when it gets one argument" {
  setup_test "$tree"

  run -2 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" "$tree/running"

  refute_output
  assert_stderr 'usage: compare-system-manifests.sh <running manifest> <new manifest>'
}
