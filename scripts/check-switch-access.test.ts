import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubNixosSsh } from './src/test-utils/create-stub-nixos-ssh.ts';
import { readSwitchCalls } from './src/test-utils/read-switch-calls.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

function setupTest() {
  const temp = createTempDir('check-switch-access-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'check-switch-access.sh'),
    args: [],
    commands: ['mkdir', 'timeout', 'tr'],
    env: {},
  };
}

test('it passes with no output when ssh reaches the host', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { answers: { access: {} } });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ['ssh', '-o', 'BatchMode=yes', 'root@geoffcloud', 'true'],
  ]);
});

test("it tells ssh to learn the host's key on first use", async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { answers: { access: {} } });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const config = await Bun.file(join(ctx.tempDirectory, 'home', '.ssh', 'config')).text();

  expect(config).toBe('StrictHostKeyChecking accept-new\n');

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ['ssh', '-o', 'BatchMode=yes', 'root@geoffcloud', 'true'],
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
    answers: {
      access: { exitCode: 255, stderr: 'root@geoffcloud: Permission denied (publickey).\n' },
    },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr:
      'held: the job cannot ssh to root@geoffcloud (exit 255; ssh said: root@geoffcloud: Permission denied (publickey).). Finish the host-switch identity set-up in docs/runbooks/prod-apply.md#set-up-the-host-switch-identity, then rerun the job.\n',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ['ssh', '-o', 'BatchMode=yes', 'root@geoffcloud', 'true'],
  ]);
});

test('it fails with a usage error when it gets an argument', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { answers: {} });

  const result = await runBashScript({ ...ctx, args: ['extra'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: check-switch-access.sh\n',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([]);
});
