import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { updateEnv } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLoopbackSsh } from './create-stub-loopback-ssh.ts';
import { runBashScript } from './run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('create-stub-loopback-ssh-');
  const script = join(temp.path, 'run.sh');

  await writeFile(script, 'ssh "$@"\n');

  return { tempDirectory: temp.path, stubDirectory: join(temp.path, 'bin'), script };
}

test('it hands a loopback call to the real ssh, which refuses a dead port with exit 255', async () => {
  const ctx = await setupTest();

  const ssh = createStubLoopbackSsh(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: ['-o', 'BatchMode=yes', 'ssh://root@127.0.0.1:1', 'true'],
    commands: [],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr: 'ssh: connect to host 127.0.0.1 port 1: Connection refused\r\n',
  });

  expect(ssh.readCalls().map((call) => call.argv)).toStrictEqual([
    ['-o', 'BatchMode=yes', 'ssh://root@127.0.0.1:1', 'true'],
  ]);
});

// the .invalid names never resolve, so a broken guard reaches no host
test.each([
  { call: 'to another destination', args: ['-o', 'BatchMode=yes', 'root@host.invalid', 'true'] },
  {
    call: 'with an option after the destination',
    args: ['-o', 'BatchMode=yes', 'ssh://root@127.0.0.1:1', '-v'],
  },
  { call: 'without batch mode', args: ['ssh://root@127.0.0.1:1', 'true'] },
])('it fails closed with exit 97 on a call $call', async (row) => {
  const ctx = await setupTest();

  createStubLoopbackSsh(ctx.stubDirectory);

  const result = await runBashScript({ ...ctx, args: row.args, commands: [], env: {} });

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: ${row.args.join(' ')}\n`,
  });
});

test("it hands a call to the system ssh, not one on the caller's PATH", async () => {
  const ctx = await setupTest();

  const other = join(ctx.tempDirectory, 'other');

  createStubBin(other, 'ssh', { answers: [{ args: [], stdout: 'another ssh\n' }] });
  updateEnv('PATH', `${other}:${process.env['PATH'] ?? ''}`);
  createStubLoopbackSsh(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: ['-o', 'BatchMode=yes', 'ssh://root@127.0.0.1:1', 'true'],
    commands: [],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr: 'ssh: connect to host 127.0.0.1 port 1: Connection refused\r\n',
  });
});
