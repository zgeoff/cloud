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
  { call: 'list', exitCode: 0, stdout: '[{"id":"imp_1"}]\n', stderr: '' },
  { call: 'images builds', exitCode: 0, stdout: '[{"name":"lamp"}]\n', stderr: '' },
  { call: 'stop anvil', exitCode: 0, stdout: '{"name":"anvil","state":"stopped"}\n', stderr: '' },
  {
    call: 'list --builders',
    exitCode: 2,
    stdout: '',
    stderr:
      '{"error":{"kind":"usage","message":"unknown flag --builders for list (see --help)"}}\n',
  },
  { call: 'ls', exitCode: 97, stdout: '', stderr: 'unexpected: ls\n' },
] as const)('it answers impz $call with exit $exitCode', async (row) => {
  const ctx = setupTest();

  const host = createStubImpzHost(ctx.directory, {
    imps: '[{"id":"imp_1"}]',
    builds: '[{"name":"lamp"}]',
  });

  const result = await runProcess([
    join(ctx.directory, 'ssh'),
    '-o',
    'BatchMode=yes',
    'root@geoffcloud',
    `podman exec imp-host impz ${row.call}`,
  ]);

  expect(result).toStrictEqual({
    exitCode: row.exitCode,
    stdout: Buffer.from(row.stdout),
    stderr: Buffer.from(row.stderr),
    timedOut: false,
  });

  expect(host.readImpzCalls()).toStrictEqual([row.call.split(' ')]);
});

test('it refuses the listing with the given error and exit 1', async () => {
  const ctx = setupTest();

  createStubImpzHost(ctx.directory, { listingRefusal: 'refused\n' });

  const result = await runProcess([
    join(ctx.directory, 'ssh'),
    '-o',
    'BatchMode=yes',
    'root@geoffcloud',
    'podman exec imp-host impz list',
  ]);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: Buffer.from(''),
    stderr: Buffer.from('refused\n'),
    timedOut: false,
  });
});

test('it refuses a call to another destination with exit 97', async () => {
  const ctx = setupTest();

  createStubImpzHost(ctx.directory, {});

  const result = await runProcess([
    join(ctx.directory, 'ssh'),
    '-o',
    'BatchMode=yes',
    'root@elsewhere',
    'true',
  ]);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: Buffer.from(''),
    stderr: Buffer.from('unexpected: -o BatchMode=yes root@elsewhere true\n'),
    timedOut: false,
  });
});
