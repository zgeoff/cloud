import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubNixosSsh } from './src/test-utils/create-stub-nixos-ssh.ts';
import { readSwitchCalls } from './src/test-utils/read-switch-calls.ts';

function setupTest() {
  const temp = createTempDir('check-switch-access-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'check-switch-access.sh'),
    args: [],
    commands: ['bash', 'dirname', 'jq', 'mkdir', 'timeout', 'tr'],
    env: {},
  };
}

test('it passes with no output when ssh reaches the host', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { host: 'root@100.69.47.33', answers: { access: {} } });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ['ssh', '-o', 'BatchMode=yes', 'root@100.69.47.33', 'true'],
  ]);
});

test("it tells ssh to learn the host's key on first use", async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { host: 'root@100.69.47.33', answers: { access: {} } });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const config = await Bun.file(join(ctx.tempDirectory, 'home', '.ssh', 'config')).text();

  expect(config).toBe('StrictHostKeyChecking accept-new\n');

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ['ssh', '-o', 'BatchMode=yes', 'root@100.69.47.33', 'true'],
  ]);
});

test('it reaches the host that GEOFFCLOUD_HOST names', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { host: 'root@other.test', answers: { access: {} } });

  const result = await runBashScript({ ...ctx, env: { GEOFFCLOUD_HOST: 'root@other.test' } });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ['ssh', '-o', 'BatchMode=yes', 'root@other.test', 'true'],
  ]);
});

test("it holds and names the owner's set-up when ssh is refused", async () => {
  const ctx = setupTest();

  // the line OpenSSH's sshconnect2.c prints for a refused key, not run against a real sshd
  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@100.69.47.33',
    answers: {
      access: { exitCode: 255, stderr: 'root@100.69.47.33: Permission denied (publickey).\n' },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr:
      'held: the job cannot ssh to root@100.69.47.33 (exit 255; ssh said: root@100.69.47.33: Permission denied (publickey).). Finish the host-switch identity set-up in docs/runbooks/prod-apply.md#set-up-the-host-switch-identity, then rerun the job.\n',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ['ssh', '-o', 'BatchMode=yes', 'root@100.69.47.33', 'true'],
  ]);
});

test('it fails with a usage error when it gets an argument', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { host: 'root@100.69.47.33', answers: {} });

  const result = await runBashScript({ ...ctx, args: ['extra'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: check-switch-access.sh\n',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});

test("it reaches the home server at its own address, whatever geoffcloud's override says", async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { host: 'root@100.77.108.100', answers: { access: {} } });

  const result = await runBashScript({
    ...ctx,
    env: { SWITCH_TARGET: 'geoffcloud-home', GEOFFCLOUD_HOST: 'root@other.test' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

test('it reaches the home server under GEOFFCLOUD_HOME_HOST', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { host: 'root@home.test', answers: { access: {} } });

  const result = await runBashScript({
    ...ctx,
    env: { SWITCH_TARGET: 'geoffcloud-home', GEOFFCLOUD_HOME_HOST: 'root@home.test' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

test('it fails the switch, not holds it, when the home server is unreachable', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@100.77.108.100',
    answers: {
      access: {
        exitCode: 255,
        stderr: 'ssh: connect to host 100.77.108.100 port 22: Connection timed out\r\n',
      },
    },
  });

  const result = await runBashScript({ ...ctx, env: { SWITCH_TARGET: 'geoffcloud-home' } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'the job cannot ssh to root@100.77.108.100 (exit 255; ssh said: ssh: connect to host 100.77.108.100 port 22: Connection timed out). Check that the server is on and in the tailnet, and its set-up in docs/runbooks/home-server.md#let-the-main-run-switch-it, then rerun the job.\n',
  });
});
