import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runProcess } from '../../run-process.ts';
import { createStubImpzHost } from './create-stub-impz-host.ts';

function setupTest() {
  const temp = createTempDir('create-stub-impz-host-');

  return { directory: join(temp.path, 'bin') };
}

test.each([
  [8, 'info --json', 0, '{"version":"8.21.0"}\n'],
  [8, 'info', 0, 'version     8.0.0\n'],
  [9, 'info', 0, '{"version":"8.21.0"}\n'],
  [9, 'info --json', 2, ''],
] as const)('it answers impz %i’s %s with exit %i', async (version, call, exitCode, stdout) => {
  const ctx = setupTest();
  const host = createStubImpzHost(ctx.directory, { version, info: '{"version":"8.21.0"}' });

  const result = await runProcess([
    join(ctx.directory, 'ssh'),
    '-o',
    'BatchMode=yes',
    'root@geoffcloud',
    `podman exec imp-host impz ${call}`,
  ]);

  expect([result.exitCode, result.stdout.toString()]).toStrictEqual([exitCode, stdout]);
  expect(host.readImpzCalls()).toStrictEqual([call.split(' ')]);
});

test('it refuses a call to another destination with exit 97', async () => {
  const ctx = setupTest();

  createStubImpzHost(ctx.directory, { version: 9 });

  const result = await runProcess([
    join(ctx.directory, 'ssh'),
    '-o',
    'BatchMode=yes',
    'root@elsewhere',
    'true',
  ]);

  expect(result.exitCode).toBe(97);
});
