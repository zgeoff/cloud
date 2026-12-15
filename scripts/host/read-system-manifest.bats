#!/usr/bin/env bats
# bats file_tags=suite:scripts
# Test for host/read-system-manifest.sh: against a system folder in the case tree, laid out as a
# NixOS system's toplevel is (symlinks into a fake store), it prints the kernel, the initrd, the
# kernel parameters, the huge page pool, the bootloader installer, a hash of the activation script
# with store hashes removed, and a hash of each access, mount table and mount unit file, following
# the symlinks. It fails, printing no manifest line for what it could not read, for a path that is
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
  mkdir -p "$tree/home" "$tree/tmp" "$tree/store/linux" "$tree/store/etc/ssh" "$tree/store/etc/sysctl.d" \
    "$tree/store/units" "$tree/store/bin" "$tree/system"
  : > "$tree/store/linux/bzImage"
  : > "$tree/store/initrd"
  echo 'init=/store/system/init console=ttyS0' > "$tree/store/kernel-params"
  ln -s "$tree/store/linux/bzImage" "$tree/system/kernel"
  ln -s "$tree/store/initrd" "$tree/system/initrd"
  ln -s "$tree/store/kernel-params" "$tree/system/kernel-params"
  cat > "$tree/store/activate" << 'EOF'
#!/nix/store/7n1hai8jk6vgc967drgkqi6k7j6ff28q-bash-5.3p9/bin/bash
systemConfig='/nix/store/2s0s9s0mf1f6ifgbd6skbjfc0ppy02p0-nixos-system-geoffcloud-26.05'
/nix/store/rg5rf512szdxmnj9qal3wfdnpfsx38qi-setup-etc.pl /nix/store/nmmixh6i83rfxqp213hjk8j0k7749gji-etc/etc
EOF
  ln -s "$tree/store/activate" "$tree/system/activate"
  # the lines of makeWrapper's wrapper that the script reads, as a build at the pinned nixpkgs wrote them
  cat > "$tree/store/bin/switch-to-configuration" << 'EOF'
#! /nix/store/7n1hai8jk6vgc967drgkqi6k7j6ff28q-bash-5.3p9/bin/bash -e
export INSTALL_BOOTLOADER='/nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh'
exec -a "$0" "/store/bin/.switch-to-configuration-wrapped"  "$@"
EOF
  ln -s "$tree/store/bin" "$tree/system/bin"
  echo 'PermitRootLogin prohibit-password' > "$tree/store/etc/ssh/sshd_config"
  echo '/dev/disk/by-partlabel/disk-root-ESP /boot vfat umask=0077 0 2' > "$tree/store/etc/fstab"
  echo 'vm.nr_hugepages=4096' > "$tree/store/etc/sysctl.d/60-nixos.conf"
  mkdir "$tree/store/etc/systemd"
  ln -s "$tree/store/units" "$tree/store/etc/systemd/system"
  echo 'ExecStart=sshd' > "$tree/store/units/sshd.service"
  echo 'ExecStart=tailscaled' > "$tree/store/units/tailscaled.service"
  echo 'ExecStart=nft' > "$tree/store/units/nftables.service"
  echo 'ExecStart=gateway' > "$tree/store/units/model-gateway.service"
  echo 'What=tank/rancher' > "$tree/store/units/var-lib-rancher.mount"
  mkdir "$tree/store/units/tailscaled.service.d"
  echo 'Environment=TS_DEBUG=0' > "$tree/store/units/tailscaled.service.d/overrides.conf"
  ln -s "$tree/store/etc" "$tree/system/etc"
}

# sha <text>: the sha256 of the text with a newline after it, as echo wrote it into a file
sha() {
  printf '%s\n' "$1" | sha256sum | cut -d' ' -f1
}

# activate_sha: the hash of the case's activation script with each store path's hash removed
activate_sha() {
  sha $'#!/nix/store/bash-5.3p9/bin/bash\nsystemConfig=\'/nix/store/nixos-system-geoffcloud-26.05\'\n/nix/store/setup-etc.pl /nix/store/etc/etc'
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
nr-hugepages 4096
bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh
activate $(activate_sha)
file fstab $(sha '/dev/disk/by-partlabel/disk-root-ESP /boot vfat umask=0077 0 2')
file ssh/sshd_config $(sha 'PermitRootLogin prohibit-password')
unit nftables.service $(sha 'ExecStart=nft')
unit sshd.service $(sha 'ExecStart=sshd')
unit tailscaled.service $(sha 'ExecStart=tailscaled')
unit tailscaled.service.d/overrides.conf $(sha 'Environment=TS_DEBUG=0')
unit var-lib-rancher.mount $(sha 'What=tank/rancher')
EOF
}

@test "it prints the same activation hash for a script whose store paths differ only in their hashes" {
  setup_test "$tree"
  sed -i 's|2s0s9s0mf1f6ifgbd6skbjfc0ppy02p0|vbsl8ib5pqbqjiapl91bl97sq84ga8jh|; s|nmmixh6i83rfxqp213hjk8j0k7749gji|26cj2hygwxnlvckx287rsmw8553m75j3|' \
    "$tree/store/activate"

  read_manifest

  assert_success
  refute_stderr
  run -0 grep -x "activate $(activate_sha)" <<< "$output"
}

@test "it prints another activation hash when a snippet of the script changes" {
  setup_test "$tree"
  echo 'systemctl stop k3s.service' >> "$tree/store/activate"

  read_manifest

  assert_success
  refute_stderr
  run -1 grep -x "activate $(activate_sha)" <<< "$output"
}

@test "it prints none for the huge page pool of a system whose sysctl file sets none" {
  setup_test "$tree"
  echo 'kernel.panic=10' > "$tree/store/etc/sysctl.d/60-nixos.conf"

  read_manifest

  assert_success
  refute_stderr
  run -0 grep -x 'nr-hugepages none' <<< "$output"
}

@test "it prints another hash when a unit's text changes" {
  setup_test "$tree"
  echo 'ExecStart=nft -f new-rules' > "$tree/store/units/nftables.service"

  read_manifest

  assert_success
  refute_stderr
  run -0 grep -x "unit nftables.service $(sha 'ExecStart=nft -f new-rules')" <<< "$output"
}

@test "it prints another hash when a drop-in of a unit changes" {
  setup_test "$tree"
  echo 'Environment=TS_DEBUG=1' > "$tree/store/units/tailscaled.service.d/overrides.conf"

  read_manifest

  assert_success
  refute_stderr
  run -0 grep -x "unit tailscaled.service.d/overrides.conf $(sha 'Environment=TS_DEBUG=1')" <<< "$output"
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

@test "it fails when the kernel parameters cannot be read" {
  setup_test "$tree"
  rm "$tree/store/kernel-params"

  read_manifest

  assert_failure 1
  assert_output - << EOF
kernel $tree/store/linux/bzImage
initrd $tree/store/initrd
EOF
  assert_stderr - << EOF
cat: $tree/system/kernel-params: No such file or directory
read-system-manifest: cannot read $tree/system/kernel-params
EOF
}

@test "it fails when the kernel parameters are empty" {
  setup_test "$tree"
  : > "$tree/store/kernel-params"

  read_manifest

  assert_failure 1
  assert_output - << EOF
kernel $tree/store/linux/bzImage
initrd $tree/store/initrd
EOF
  assert_stderr "read-system-manifest: $tree/system/kernel-params is empty"
}

@test "it fails when the sysctl file is missing" {
  setup_test "$tree"
  rm "$tree/store/etc/sysctl.d/60-nixos.conf"

  read_manifest

  assert_failure 1
  assert_output - << EOF
kernel $tree/store/linux/bzImage
initrd $tree/store/initrd
kernel-params init=/store/system/init console=ttyS0
EOF
  assert_stderr - << EOF
cat: $tree/system/etc/sysctl.d/60-nixos.conf: No such file or directory
read-system-manifest: cannot read $tree/system/etc/sysctl.d/60-nixos.conf
EOF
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
nr-hugepages 4096
EOF
  assert_stderr "read-system-manifest: $tree/system/bin/switch-to-configuration sets INSTALL_BOOTLOADER to one store path 0 times, not once"
}

@test "it fails when the activation script is missing" {
  setup_test "$tree"
  rm "$tree/store/activate"

  read_manifest

  assert_failure 1
  assert_output - << EOF
kernel $tree/store/linux/bzImage
initrd $tree/store/initrd
kernel-params init=/store/system/init console=ttyS0
nr-hugepages 4096
bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh
EOF
  assert_stderr - << EOF
sed: can't read $tree/system/activate: No such file or directory
read-system-manifest: cannot read $tree/system/activate
EOF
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
nr-hugepages 4096
bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh
activate $(activate_sha)
file fstab $(sha '/dev/disk/by-partlabel/disk-root-ESP /boot vfat umask=0077 0 2')
EOF
  assert_stderr - << EOF
sha256sum: ssh/sshd_config: Permission denied
read-system-manifest: cannot hash ssh/sshd_config
EOF
}

@test "it fails when a folder it lists is unreadable" {
  setup_test "$tree"
  chmod 000 "$tree/store/etc/ssh"

  run --separate-stderr run_with_file_modes env -i PATH=/usr/bin:/bin HOME="$tree/home" TMPDIR="$tree/tmp" \
    bash "$script" "$tree/system"
  chmod 755 "$tree/store/etc/ssh"

  assert_failure 1
  assert_output - << EOF
kernel $tree/store/linux/bzImage
initrd $tree/store/initrd
kernel-params init=/store/system/init console=ttyS0
nr-hugepages 4096
bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh
activate $(activate_sha)
EOF
  assert_stderr - << EOF
find: 'ssh': Permission denied
read-system-manifest: cannot list the access files of $tree/system/etc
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
nr-hugepages 4096
bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh
activate $(activate_sha)
file fstab $(sha '/dev/disk/by-partlabel/disk-root-ESP /boot vfat umask=0077 0 2')
file ssh/sshd_config $(sha 'PermitRootLogin prohibit-password')
EOF
  assert_stderr "read-system-manifest: $tree/system/etc/systemd/system is no folder"
}
