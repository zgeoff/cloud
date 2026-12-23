import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubNixosSsh } from './src/test-utils/create-stub-nixos-ssh.ts';

function setupTest() {
  const temp = createTempDir('check-imp-start-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'check-imp-start.sh'),
    args: ['root@geoffcloud'],
    commands: ['jq', 'timeout'],
    env: {},
  };
}

test('it passes when impd starts an imp, runs a command in it and removes it', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, { answers: { startImp: [{}] } });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

test('it fails with the reason when impd cannot start the imp', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    answers: { startImp: [{ stderr: 'impz: the VM did not start\n', exitCode: 1 }] },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'impz: the VM did not start\nimpd could not start an imp, run a command in it and remove it; look for a switch-check imp left behind with `impz ls`\n',
  });
});

test('it fails when nixie names no fetch image', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', { answers: [{ args: [], stdout: '{"fetch":{}}\n' }] });

  const result = await runBashScript(ctx);

  expect(result).toMatchObject({
    exitCode: 1,
    stderr: "cannot read an image to start an imp on from nixie's sandbox manifest\n",
  });
});
