import { expect, test } from 'bun:test';
import { chmod, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from '../src/test-utils/run-bash-script.ts';
import { writeFileModesScript } from '../src/test-utils/write-file-modes-script.ts';

// a system whose etc, units and wrapper link into a store folder, as a toplevel's do
async function setupTest() {
  const temp = createTempDir('read-system-manifest-');
  const store = join(temp.path, 'store');
  const system = join(temp.path, 'system');
  const units = join(store, 'units');

  await mkdir(join(store, 'linux'), { recursive: true });
  await mkdir(join(store, 'etc', 'ssh'), { recursive: true });
  await mkdir(join(store, 'etc', 'systemd'));
  await mkdir(join(store, 'bin'));
  await mkdir(join(units, 'tailscaled.service.d'), { recursive: true });
  await mkdir(join(units, 'multi-user.target.wants'));
  await mkdir(system);
  await writeFile(join(store, 'linux', 'bzImage'), '');
  await writeFile(join(store, 'initrd'), '');
  await writeFile(join(store, 'kernel-params'), 'init=/store/system/init console=ttyS0\n');
  await symlink(join(store, 'linux', 'bzImage'), join(system, 'kernel'));
  await symlink(join(store, 'initrd'), join(system, 'initrd'));
  await symlink(join(store, 'kernel-params'), join(system, 'kernel-params'));

  // the lines of makeWrapper's wrapper that the script reads, as a build at the pinned nixpkgs wrote
  // them
  await writeFile(
    join(store, 'bin', 'switch-to-configuration'),
    [
      '#! /nix/store/7n1hai8jk6vgc967drgkqi6k7j6ff28q-bash-5.3p9/bin/bash -e',
      "export INSTALL_BOOTLOADER='/nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh'",
      'exec -a "$0" "/store/bin/.switch-to-configuration-wrapped"  "$@"',
      '',
    ].join('\n'),
  );

  await symlink(join(store, 'bin'), join(system, 'bin'));
  await writeFile(join(store, 'etc', 'ssh', 'sshd_config'), 'PermitRootLogin prohibit-password\n');

  await writeFile(
    join(store, 'etc', 'fstab'),
    '/dev/disk/by-partlabel/disk-root-ESP /boot vfat umask=0077 0 2\n',
  );

  await symlink(units, join(store, 'etc', 'systemd', 'system'));
  await writeFile(join(units, 'sshd.service'), 'ExecStart=sshd\n');
  await writeFile(join(units, 'tailscaled.service'), 'ExecStart=tailscaled\n');
  await writeFile(join(units, 'nftables.service'), 'ExecStart=nft\n');
  await writeFile(join(units, 'model-gateway.service'), 'ExecStart=gateway\n');
  await writeFile(join(units, 'var-lib-rancher.mount'), 'What=tank/rancher\n');

  await writeFile(
    join(units, 'tailscaled.service.d', 'overrides.conf'),
    'Environment=TS_DEBUG=0\n',
  );

  // the link that starts tailscaled at boot, relative as NixOS writes a target's wants links
  await symlink(
    '../tailscaled.service',
    join(units, 'multi-user.target.wants', 'tailscaled.service'),
  );

  await symlink(join(store, 'etc'), join(system, 'etc'));

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'read-system-manifest.sh'),
    commands: ['mktemp', 'rm', 'readlink', 'cat', 'sed', 'grep', 'sort', 'sha256sum', 'find'],
    env: {},
    store,
    system,
  };
}

test('it prints the facts of a system that decide boot, storage and access', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: [ctx.system] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `kernel ${ctx.store}/linux/bzImage`,
      `initrd ${ctx.store}/initrd`,
      'kernel-params init=/store/system/init console=ttyS0',
      'bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh',
      'file fstab 3bbb3d22beb907fb1b9f2addce0a6fa8a65a381b616dc7a99f1c589d06fa3bda',
      'file ssh/sshd_config 2282df6409f24a22d8996e35eda6f155e68eae0d960d12132dee78f6e5707f75',
      'unit multi-user.target.wants/tailscaled.service 88c70b37d195e0e8a1eabee7a5c04e52324e01c35c77a8a923d98fcc30ce1626',
      'unit nftables.service 1e46dc6ebe0a77a395531d5d042fbe3dec68253155d9bb76d68efa1da887a4e0',
      'unit sshd.service 7ce443d9482b2fded8cf99e991f2f18e1859824d1a05978619c72c899406dc71',
      'unit tailscaled.service 88c70b37d195e0e8a1eabee7a5c04e52324e01c35c77a8a923d98fcc30ce1626',
      'unit tailscaled.service.d/overrides.conf 668d7e0b4cba33e99dd8356e8927593f41e5b2313bbb7f8a652d7974a760db93',
      'unit var-lib-rancher.mount cce180086daf32a36740774c823268f8ae6696496af698c10b771ba39ed74760',
      '',
    ].join('\n'),
    stderr: '',
  });
});

test('it prints no wants line for an access unit that no target starts at boot', async () => {
  const ctx = await setupTest();

  await rm(join(ctx.store, 'units', 'multi-user.target.wants', 'tailscaled.service'));

  const result = await runBashScript({ ...ctx, args: [ctx.system] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `kernel ${ctx.store}/linux/bzImage`,
      `initrd ${ctx.store}/initrd`,
      'kernel-params init=/store/system/init console=ttyS0',
      'bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh',
      'file fstab 3bbb3d22beb907fb1b9f2addce0a6fa8a65a381b616dc7a99f1c589d06fa3bda',
      'file ssh/sshd_config 2282df6409f24a22d8996e35eda6f155e68eae0d960d12132dee78f6e5707f75',
      'unit nftables.service 1e46dc6ebe0a77a395531d5d042fbe3dec68253155d9bb76d68efa1da887a4e0',
      'unit sshd.service 7ce443d9482b2fded8cf99e991f2f18e1859824d1a05978619c72c899406dc71',
      'unit tailscaled.service 88c70b37d195e0e8a1eabee7a5c04e52324e01c35c77a8a923d98fcc30ce1626',
      'unit tailscaled.service.d/overrides.conf 668d7e0b4cba33e99dd8356e8927593f41e5b2313bbb7f8a652d7974a760db93',
      'unit var-lib-rancher.mount cce180086daf32a36740774c823268f8ae6696496af698c10b771ba39ed74760',
      '',
    ].join('\n'),
    stderr: '',
  });
});

test("it prints another hash when a unit's text changes", async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.store, 'units', 'nftables.service'), 'ExecStart=nft -f new-rules\n');

  const result = await runBashScript({ ...ctx, args: [ctx.system] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: [
      `kernel ${ctx.store}/linux/bzImage`,
      `initrd ${ctx.store}/initrd`,
      'kernel-params init=/store/system/init console=ttyS0',
      'bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh',
      'file fstab 3bbb3d22beb907fb1b9f2addce0a6fa8a65a381b616dc7a99f1c589d06fa3bda',
      'file ssh/sshd_config 2282df6409f24a22d8996e35eda6f155e68eae0d960d12132dee78f6e5707f75',
      'unit multi-user.target.wants/tailscaled.service 88c70b37d195e0e8a1eabee7a5c04e52324e01c35c77a8a923d98fcc30ce1626',
      'unit nftables.service 9fb76e624707409ae9becda2716da01ad4a5eaca74af24e94f8708a840078b6c',
      'unit sshd.service 7ce443d9482b2fded8cf99e991f2f18e1859824d1a05978619c72c899406dc71',
      'unit tailscaled.service 88c70b37d195e0e8a1eabee7a5c04e52324e01c35c77a8a923d98fcc30ce1626',
      'unit tailscaled.service.d/overrides.conf 668d7e0b4cba33e99dd8356e8927593f41e5b2313bbb7f8a652d7974a760db93',
      'unit var-lib-rancher.mount cce180086daf32a36740774c823268f8ae6696496af698c10b771ba39ed74760',
      '',
    ].join('\n'),
    stderr: '',
  });
});

test('it fails for a path that is no system', async () => {
  const ctx = await setupTest();

  const missing = join(ctx.tempDirectory, 'missing');

  const result = await runBashScript({ ...ctx, args: [missing] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `read-system-manifest: no NixOS system at '${missing}'\n`,
  });
});

test('it fails, printing no kernel line, when the kernel link resolves to nothing', async () => {
  const ctx = await setupTest();

  await rm(join(ctx.store, 'linux', 'bzImage'));

  const result = await runBashScript({ ...ctx, args: [ctx.system] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `read-system-manifest: cannot resolve ${ctx.system}/kernel\n`,
  });
});

test('it fails when the switch wrapper names no bootloader installer', async () => {
  const ctx = await setupTest();

  const wrapper = join(ctx.store, 'bin', 'switch-to-configuration');

  const text = await readFile(wrapper, 'utf8');

  await writeFile(wrapper, text.replace(/^.*INSTALL_BOOTLOADER.*\n/mu, ''));

  const result = await runBashScript({ ...ctx, args: [ctx.system] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `kernel ${ctx.store}/linux/bzImage`,
      `initrd ${ctx.store}/initrd`,
      'kernel-params init=/store/system/init console=ttyS0',
      '',
    ].join('\n'),
    stderr: `read-system-manifest: ${ctx.system}/bin/switch-to-configuration sets INSTALL_BOOTLOADER to one store path 0 times, not once\n`,
  });
});

test.skipIf(
  process.getuid?.() === 0 && Bun.which('setpriv') === null && process.env['CI'] === undefined,
)('it fails, printing no hash, when an access file is unreadable', async () => {
  const ctx = await setupTest();

  const modes = join(ctx.tempDirectory, 'modes.sh');

  const modeCommands = await writeFileModesScript(modes, ctx.script);

  await chmod(join(ctx.store, 'etc', 'ssh', 'sshd_config'), 0o000);

  const result = await runBashScript({
    ...ctx,
    script: modes,
    args: [ctx.system],
    commands: [...ctx.commands, ...modeCommands],
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `kernel ${ctx.store}/linux/bzImage`,
      `initrd ${ctx.store}/initrd`,
      'kernel-params init=/store/system/init console=ttyS0',
      'bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh',
      'file fstab 3bbb3d22beb907fb1b9f2addce0a6fa8a65a381b616dc7a99f1c589d06fa3bda',
      '',
    ].join('\n'),
    stderr:
      'sha256sum: ssh/sshd_config: Permission denied\nread-system-manifest: cannot hash ssh/sshd_config\n',
  });
});

test('it fails when the systemd unit folder is missing', async () => {
  const ctx = await setupTest();

  await rm(join(ctx.store, 'etc', 'systemd', 'system'));

  const result = await runBashScript({ ...ctx, args: [ctx.system] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: [
      `kernel ${ctx.store}/linux/bzImage`,
      `initrd ${ctx.store}/initrd`,
      'kernel-params init=/store/system/init console=ttyS0',
      'bootloader /nix/store/wpd6bcavgiqs6krrhjlibchwfca29d68-install-systemd-boot.sh',
      'file fstab 3bbb3d22beb907fb1b9f2addce0a6fa8a65a381b616dc7a99f1c589d06fa3bda',
      'file ssh/sshd_config 2282df6409f24a22d8996e35eda6f155e68eae0d960d12132dee78f6e5707f75',
      '',
    ].join('\n'),
    stderr: `read-system-manifest: ${ctx.system}/etc/systemd/system is no folder\n`,
  });
});
