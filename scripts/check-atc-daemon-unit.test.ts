import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubNixosSsh } from './src/test-utils/create-stub-nixos-ssh.ts';

function setupTest() {
  const temp = createTempDir('check-atc-daemon-unit-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'check-atc-daemon-unit.sh'),
    args: ['root@home.test'],
    commands: ['timeout', 'jq', 'dirname'],
    env: {},
  };
}

test('it passes when the unit is active and listens', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@home.test',
    answers: { atcDaemon: [{ stdout: 'active\n1\n' }] },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '== atc-daemon is active and listens\n',
    stderr: '',
  });
});

test('it fails and names the state of a unit that is not active', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@home.test',
    answers: { atcDaemon: [{ stdout: 'failed\n0\n' }] },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "atc-daemon.service on root@home.test is 'failed', not active\n",
  });
});

test('it fails when the unit is active but nothing listens on its port', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@home.test',
    answers: { atcDaemon: [{ stdout: 'active\n0\n' }] },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'atc-daemon.service on root@home.test is active but does not listen on port 8415\n',
  });
});

test('it fails when the connection drops after the daemon answered', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@home.test',
    answers: { atcDaemon: [{ stdout: 'active\n1\n', exitCode: 255 }] },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'the atc daemon on root@home.test could not be checked (ssh exit 255)\n',
  });
});
