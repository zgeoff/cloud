// A manifest of the host's running system, in the form host/read-system-manifest.sh prints.
export function buildMockSystemManifest(): string {
  return [
    'kernel /nix/store/kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk-linux-6.18/bzImage',
    'initrd /nix/store/iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii-initrd/initrd',
    'kernel-params init=/nix/store/system/init console=ttyS0',
    'bootloader /nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-install-systemd-boot.sh',
    'file fstab 5555555555555555555555555555555555555555555555555555555555555555',
    'unit sshd.service 2222222222222222222222222222222222222222222222222222222222222222',
    'unit tailscaled.service 3333333333333333333333333333333333333333333333333333333333333333',
    'unit nftables.service 4444444444444444444444444444444444444444444444444444444444444444',
    '',
  ].join('\n');
}
