import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockSwitchCalls } from './src/test-utils/build-mock-switch-calls.ts';
import { createStubNixosSsh } from './src/test-utils/create-stub-nixos-ssh.ts';
import { readSwitchCalls } from './src/test-utils/read-switch-calls.ts';

function setupTest() {
  const temp = createTempDir('top-up-hugetlb-pool-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'top-up-hugetlb-pool.sh'),
    args: ['root@home.test'],
    commands: [],
    env: {},
    calls: buildMockSwitchCalls({ host: 'root@home.test', home: '', nixImage: '' }),
  };
}

test('it compacts memory and reserves the configured pages again when the pool is short', async () => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@home.test',
    answers: { pool: [{ stdout: '18222\n18432\n' }], topUpPool: { pages: 18_432 } },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      '== root@home.test reserved 18222 of 18432 hugetlb pages; compacting memory and reserving again\n',
    stderr: '',
  });

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ctx.calls.pool,
    ctx.calls.topUpPool(18_432),
  ]);
});

test.each([
  ['a whole pool', '18432\n18432\n'],
  ['a host that configures none', '0\n'],
])('it changes nothing on %s', async (_name, counts) => {
  const ctx = setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@home.test',
    answers: { pool: [{ stdout: counts }] },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([ctx.calls.pool]);
});
