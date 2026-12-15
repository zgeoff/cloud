#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for host/read-system-manifest.sh: against a system folder in the case tree, laid out as a
# NixOS system's toplevel is (symlinks into a fake store), it prints the kernel, the initrd, the
# kernel parameters, the huge page pool, and a hash of each access file and unit, following the
# symlinks, and it fails for a path that is no system. The script runs on the host as root, and
# reads only the system folder it gets, so the case runs it with real bash on the case's tree.
#
#   bash scripts/run-bats.sh

setup_file() {
  load '../src/test-utils/bats/setup'
}

setup() {
  load '../src/test-utils/bats/setup'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/read-system-manifest.sh"
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: a system whose etc and units link into a store folder, as a toplevel's do
setup_test() {
  local tree="$1"
  mkdir -p "$tree/home" "$tree/tmp" "$tree/store/linux" "$tree/store/etc/ssh" "$tree/store/etc/sysctl.d" \
    "$tree/store/units" "$tree/system"
  : > "$tree/store/linux/bzImage"
  : > "$tree/store/initrd"
  echo 'init=/store/system/init console=ttyS0' > "$tree/store/kernel-params"
  ln -s "$tree/store/linux/bzImage" "$tree/system/kernel"
  ln -s "$tree/store/initrd" "$tree/system/initrd"
  ln -s "$tree/store/kernel-params" "$tree/system/kernel-params"
  echo 'PermitRootLogin prohibit-password' > "$tree/store/etc/ssh/sshd_config"
  echo 'vm.nr_hugepages=4096' > "$tree/store/etc/sysctl.d/60-nixos.conf"
  mkdir "$tree/store/etc/systemd"
  ln -s "$tree/store/units" "$tree/store/etc/systemd/system"
  echo 'ExecStart=sshd' > "$tree/store/units/sshd.service"
  echo 'ExecStart=tailscaled' > "$tree/store/units/tailscaled.service"
  echo 'ExecStart=nft' > "$tree/store/units/nftables.service"
  echo 'ExecStart=gateway' > "$tree/store/units/model-gateway.service"
  mkdir "$tree/store/units/tailscaled.service.d"
  echo 'Environment=TS_DEBUG=0' > "$tree/store/units/tailscaled.service.d/overrides.conf"
  ln -s "$tree/store/etc" "$tree/system/etc"
}

# sha <text>: the sha256 of the text with a newline after it, as echo wrote it into a file
sha() {
  printf '%s\n' "$1" | sha256sum | cut -d' ' -f1
}

@test "it prints the facts of a system that decide boot and access" {
  setup_test "$tree"

  run -0 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" "$tree/system"

  refute_stderr
  assert_output - << EOF
kernel $tree/store/linux/bzImage
initrd $tree/store/initrd
kernel-params init=/store/system/init console=ttyS0
nr-hugepages 4096
file ssh/sshd_config $(sha 'PermitRootLogin prohibit-password')
unit nftables.service $(sha 'ExecStart=nft')
unit sshd.service $(sha 'ExecStart=sshd')
unit tailscaled.service $(sha 'ExecStart=tailscaled')
unit tailscaled.service.d/overrides.conf $(sha 'Environment=TS_DEBUG=0')
EOF
}

@test "it prints an empty huge page pool for a system that sets none" {
  setup_test "$tree"
  rm "$tree/store/etc/sysctl.d/60-nixos.conf"

  run -0 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" "$tree/system"

  run -0 grep -x 'nr-hugepages ' <<< "$output"
}

@test "it prints another hash when a unit's text changes" {
  local before
  setup_test "$tree"
  before="$(env -i PATH=/usr/bin:/bin bash "$script" "$tree/system" | grep '^unit nftables.service')"
  echo 'ExecStart=nft -f new-rules' > "$tree/store/units/nftables.service"

  run -0 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" "$tree/system"

  run -0 grep -x "unit nftables.service $(sha 'ExecStart=nft -f new-rules')" <<< "$output"
  run -1 grep -Fx "$before" <<< "$output"
}

@test "it prints another hash when a drop-in of a unit changes" {
  setup_test "$tree"
  echo 'Environment=TS_DEBUG=1' > "$tree/store/units/tailscaled.service.d/overrides.conf"

  run -0 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" "$tree/system"

  run -0 grep -x "unit tailscaled.service.d/overrides.conf $(sha 'Environment=TS_DEBUG=1')" <<< "$output"
}

@test "it fails for a path that is no system" {
  setup_test "$tree"

  run -1 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" "$tree/missing"

  refute_output
  assert_stderr "read-system-manifest: no NixOS system at '$tree/missing'"
}
