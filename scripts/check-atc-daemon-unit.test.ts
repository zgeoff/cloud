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
    commands: ['timeout'],
    env: {},
  };
}

test('it passes when the unit is active', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@home.test',
    answers: { atcDaemon: [{ stdout: 'active\n' }] },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '== atc-daemon is active\n', stderr: '' });
});

// systemctl is-active exits 3 for a unit that is not active, and prints its state
test('it fails and names the state of a unit that is not active', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@home.test',
    answers: { atcDaemon: [{ stdout: 'failed\n', exitCode: 3 }] },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "atc-daemon.service on root@home.test is 'failed', not active\n",
  });
});
