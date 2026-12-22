import { expect, test } from 'bun:test';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubBashSsh } from './create-stub-bash-ssh.ts';
import { runBashScript } from './run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('create-stub-bash-ssh-');
  const script = join(temp.path, 'run.sh');
  const stubDirectory = join(temp.path, 'bin');
  const hostDirectory = join(temp.path, 'host');
  const hostStubDirectory = join(temp.path, 'host-bin');

  await writeFile(script, 'ssh "$@"\n');

  const ssh = createStubBashSsh(stubDirectory, {
    host: 'root@geoffcloud',
    hostDirectory,
    hostStubDirectory,
  });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    hostDirectory,
    hostStubDirectory,
    script,
    ssh,
  };
}

test("it runs the command here with its stdin and the host's PATH", async () => {
  const ctx = await setupTest();

  createStubBin(ctx.hostStubDirectory, 'host-tool', {
    answers: [{ args: ['arg', 'from stdin'], stdout: 'host tool ran\n' }],
  });

  const command = `bash -c 'read -r line; host-tool "$1" "$line"; exit 3' _ arg`;

  const result = await runBashScript({
    ...ctx,
    args: ['-o', 'BatchMode=yes', 'root@geoffcloud', command],
    commands: [],
    env: {},
    stdin: 'from stdin\n',
  });

  expect(result).toStrictEqual({ exitCode: 3, stdout: 'host tool ran\n', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['ssh', '-o', 'BatchMode=yes', 'root@geoffcloud', command]]);
});

test("it forwards none of the caller's environment", async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    args: ['-o', 'BatchMode=yes', 'root@geoffcloud', "bash -c 'printenv KETTLE'"],
    commands: [],
    env: { KETTLE: 'from-the-caller' },
  });

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: '' });
});

test('it runs the command from the host folder with a HOME inside it', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    args: ['-o', 'BatchMode=yes', 'root@geoffcloud', `bash -c 'echo "$PWD $HOME"'`],
    commands: [],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.hostDirectory} ${ctx.hostDirectory}/root\n`,
    stderr: '',
  });
});

test.each([
  { call: 'without batch mode', args: ['root@geoffcloud', "bash -c 'true'"] },
  { call: 'to another host', args: ['-o', 'BatchMode=yes', 'root@other', "bash -c 'true'"] },
  { call: 'of two remote arguments', args: ['-o', 'BatchMode=yes', 'root@geoffcloud', 'ls', '/'] },
  { call: 'that is not bash -c', args: ['-o', 'BatchMode=yes', 'root@geoffcloud', 'ls /'] },
  {
    call: 'that names a remote tool',
    args: ['-o', 'BatchMode=yes', 'root@geoffcloud', "bash -c '/usr/bin/ssh -V'"],
  },
  {
    call: 'that uses command -p',
    args: ['-o', 'BatchMode=yes', 'root@geoffcloud', "bash -c 'command -p ls'"],
  },
])('it fails closed with exit 97 on a command $call', async (row) => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: row.args, commands: [], env: {} });

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: ${row.args.join(' ')}\n`,
  });
});

test('it fails closed with exit 97 when a remote tool on the host PATH is not executable', async () => {
  const ctx = await setupTest();

  await chmod(join(ctx.hostStubDirectory, 'scp'), 0o644);

  const result = await runBashScript({
    ...ctx,
    args: ['-o', 'BatchMode=yes', 'root@geoffcloud', "bash -c 'true'"],
    commands: [],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: scp on the host PATH is not a stand-in in ${ctx.hostStubDirectory}\n`,
  });

  expect(readStubCalls(ctx.hostStubDirectory)).toStrictEqual([]);
});
