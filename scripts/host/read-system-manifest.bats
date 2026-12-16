#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for host/read-system-manifest.sh: against a system folder in the case tree, laid out as a
# NixOS system's toplevel is (symlinks into a fake store), it prints the kernel, the initrd, the
# kernel parameters, the bootloader installer, and a hash of each access file, mount table, mount
# unit and boot link of an access unit, following the symlinks. It fails, printing no manifest line for what it could not read, for a path that is
# no system and for any read, hash or listing that fails. The script runs on the host as root, and
# reads only the system folder it gets, so the case runs it with real bash on the case's tree; a
# case with an unreadable file runs it through run_with_file_modes, so the mode binds root too.
#
#   bash scripts/run-bats.sh

setup_file() {
  load '../src/test-utils/bats/setup'
}

setup() {
  load '../src/test-utils/bats/setup'
  load '../src/test-utils/shell/run-with-file-modes.sh'
  # fixed, so the files the cases write do not depend on the caller's umask
  umask 022
  script="$BATS_TEST_DIRNAME/read-system-manifest.sh"
  tree="$BATS_TEST_TMPDIR"
}

teardown() {
  stop_timeout_watchdog
}

# setup_test <tree>: a system whose etc, units and wrapper link into a store folder, as a toplevel's
# do
setup_test() {
  local tree="$1"
  mkdir -p "$tree/home" "$tree/tmp" "$tree/store/linux" "$tree/store/etc/ssh" \
    "$tree/store/units" "$tree/store/bin" "$tree/system"
  : > "$tree/store/linux/bzImage"
  : > "$tree/store/initrd"
  echo 'init=/store/system/init console=ttyS0' > "$tree/store/kernel-params"
  ln -s "$tree/store/linux/bzImage" "$tree/system/kernel"
  ln -s "$tree/store/initrd" "$tree/system/initrd"
  ln -s "$tree/store/kernel-params" "$tree/system/kernel-params"
  # the lines of makeWrapper's wrapper that the script reads, as a build at the pinned nixpkgs wrote them
  cat > "$tree/store/bin/switch-to-configuration" << 'EOF'
#! /nix/store/7n1hai8jk6vgc967drgkqi6k7j6ff28q-bash-5.3p9/bin/bash -e
export INSTALL_BOOTLOADER='/nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh'
exec -a "$0" "/store/bin/.switch-to-configuration-wrapped"  "$@"
EOF
  ln -s "$tree/store/bin" "$tree/system/bin"
  echo 'PermitRootLogin prohibit-password' > "$tree/store/etc/ssh/sshd_config"
  echo '/dev/disk/by-partlabel/disk-root-ESP /boot vfat umask=0077 0 2' > "$tree/store/etc/fstab"
  mkdir "$tree/store/etc/systemd"
  ln -s "$tree/store/units" "$tree/store/etc/systemd/system"
  echo 'ExecStart=sshd' > "$tree/store/units/sshd.service"
  echo 'ExecStart=tailscaled' > "$tree/store/units/tailscaled.service"
  echo 'ExecStart=nft' > "$tree/store/units/nftables.service"
  echo 'ExecStart=gateway' > "$tree/store/units/model-gateway.service"
  echo 'What=tank/rancher' > "$tree/store/units/var-lib-rancher.mount"
  mkdir "$tree/store/units/tailscaled.service.d"
  echo 'Environment=TS_DEBUG=0' > "$tree/store/units/tailscaled.service.d/overrides.conf"
  # the link that starts tailscaled at boot, relative as NixOS writes a target's wants links
  mkdir "$tree/store/units/multi-user.target.wants"
  ln -s ../tailscaled.service "$tree/store/units/multi-user.target.wants/tailscaled.service"
  ln -s "$tree/store/etc" "$tree/system/etc"
}

# sha <text>: the sha256 of the text with a newline after it, as echo wrote it into a file
sha() {
  printf '%s\n' "$1" | sha256sum | cut -d' ' -f1
}

# read_manifest: the script on the case's system, with exit status, stdout and stderr apart
read_manifest() {
  run --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" "$tree/system"
}

@test "it prints the facts of a system that decide boot, storage and access" {
  setup_test "$tree"

  read_manifest

  assert_success
  refute_stderr
  assert_output - << EOF
kernel $tree/store/linux/bzImage
initrd $tree/store/initrd
kernel-params init=/store/system/init console=ttyS0
bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh
file fstab $(sha '/dev/disk/by-partlabel/disk-root-ESP /boot vfat umask=0077 0 2')
file ssh/sshd_config $(sha 'PermitRootLogin prohibit-password')
unit multi-user.target.wants/tailscaled.service $(sha 'ExecStart=tailscaled')
unit nftables.service $(sha 'ExecStart=nft')
unit sshd.service $(sha 'ExecStart=sshd')
unit tailscaled.service $(sha 'ExecStart=tailscaled')
unit tailscaled.service.d/overrides.conf $(sha 'Environment=TS_DEBUG=0')
unit var-lib-rancher.mount $(sha 'What=tank/rancher')
EOF
}

@test "it prints no wants line for an access unit that no target starts at boot" {
  setup_test "$tree"
  rm "$tree/store/units/multi-user.target.wants/tailscaled.service"

  read_manifest

  assert_success
  refute_stderr
  assert_output - << EOF
kernel $tree/store/linux/bzImage
initrd $tree/store/initrd
kernel-params init=/store/system/init console=ttyS0
bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh
file fstab $(sha '/dev/disk/by-partlabel/disk-root-ESP /boot vfat umask=0077 0 2')
file ssh/sshd_config $(sha 'PermitRootLogin prohibit-password')
unit nftables.service $(sha 'ExecStart=nft')
unit sshd.service $(sha 'ExecStart=sshd')
unit tailscaled.service $(sha 'ExecStart=tailscaled')
unit tailscaled.service.d/overrides.conf $(sha 'Environment=TS_DEBUG=0')
unit var-lib-rancher.mount $(sha 'What=tank/rancher')
EOF
}

@test "it prints another hash when a unit's text changes" {
  setup_test "$tree"
  echo 'ExecStart=nft -f new-rules' > "$tree/store/units/nftables.service"

  read_manifest

  assert_success
  refute_stderr
  run -0 grep -x "unit nftables.service $(sha 'ExecStart=nft -f new-rules')" <<< "$output"
}

@test "it fails for a path that is no system" {
  setup_test "$tree"

  run -1 --separate-stderr env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" bash "$script" "$tree/missing"

  refute_output
  assert_stderr "read-system-manifest: no NixOS system at '$tree/missing'"
}

@test "it fails, printing no kernel line, when the kernel link resolves to nothing" {
  setup_test "$tree"
  rm "$tree/store/linux/bzImage"

  read_manifest

  assert_failure 1
  refute_output
  assert_stderr "read-system-manifest: cannot resolve $tree/system/kernel"
}

@test "it fails when the switch wrapper names no bootloader installer" {
  setup_test "$tree"
  sed -i '/INSTALL_BOOTLOADER/d' "$tree/store/bin/switch-to-configuration"

  read_manifest

  assert_failure 1
  assert_output - << EOF
kernel $tree/store/linux/bzImage
initrd $tree/store/initrd
kernel-params init=/store/system/init console=ttyS0
EOF
  assert_stderr "read-system-manifest: $tree/system/bin/switch-to-configuration sets INSTALL_BOOTLOADER to one store path 0 times, not once"
}

@test "it fails, printing no hash, when an access file is unreadable" {
  setup_test "$tree"
  chmod 000 "$tree/store/etc/ssh/sshd_config"

  run --separate-stderr run_with_file_modes env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" \
    bash "$script" "$tree/system"

  assert_failure 1
  assert_output - << EOF
kernel $tree/store/linux/bzImage
initrd $tree/store/initrd
kernel-params init=/store/system/init console=ttyS0
bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh
file fstab $(sha '/dev/disk/by-partlabel/disk-root-ESP /boot vfat umask=0077 0 2')
EOF
  assert_stderr - << EOF
sha256sum: ssh/sshd_config: Permission denied
read-system-manifest: cannot hash ssh/sshd_config
EOF
}

@test "it fails when the systemd unit folder is missing" {
  setup_test "$tree"
  rm "$tree/store/etc/systemd/system"

  read_manifest

  assert_failure 1
  assert_output - << EOF
kernel $tree/store/linux/bzImage
initrd $tree/store/initrd
kernel-params init=/store/system/init console=ttyS0
bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh
file fstab $(sha '/dev/disk/by-partlabel/disk-root-ESP /boot vfat umask=0077 0 2')
file ssh/sshd_config $(sha 'PermitRootLogin prohibit-password')
EOF
  assert_stderr "read-system-manifest: $tree/system/etc/systemd/system is no folder"
}
