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
  { version: 8, call: 'info --json', exitCode: 0, stdout: '{"version":"8.21.0"}\n', stderr: '' },
  { version: 8, call: 'info', exitCode: 0, stdout: 'version     8.0.0\n', stderr: '' },
  {
    version: 8,
    call: 'list --builders',
    exitCode: 2,
    stdout: '',
    stderr: 'impz: unknown command list (see impz --help)\n',
  },
  {
    version: 8,
    call: 'list --help',
    exitCode: 2,
    stdout: '',
    stderr: 'impz: unknown command list (see impz --help)\n',
  },
  {
    version: 9,
    call: 'list --help',
    exitCode: 0,
    stdout: 'List imps (impz list v9.0.0)\n',
    stderr: '',
  },
  { version: 9, call: 'info', exitCode: 0, stdout: '{"version":"8.21.0"}\n', stderr: '' },
  {
    version: 9,
    call: 'info --json',
    exitCode: 2,
    stdout: '',
    stderr: '{"error":{"kind":"usage","message":"unknown flag --json for info (see --help)"}}\n',
  },
  {
    version: 9,
    call: 'ls --json --builders',
    exitCode: 2,
    stdout: '',
    stderr: '{"error":{"kind":"usage","message":"unknown command ls (see impz --help)"}}\n',
  },
  {
    version: 9,
    call: 'ls --builders',
    exitCode: 2,
    stdout: '',
    stderr: '{"error":{"kind":"usage","message":"unknown command ls (see impz --help)"}}\n',
  },
] as const)('it answers impz $version’s $call with exit $exitCode', async (row) => {
  const ctx = setupTest();

  const host = createStubImpzHost(ctx.directory, {
    version: row.version,
    info: '{"version":"8.21.0"}',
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

  createStubImpzHost(ctx.directory, { version: 9, listingRefusal: 'refused\n' });

  const result = await runProcess([
    join(ctx.directory, 'ssh'),
    '-o',
    'BatchMode=yes',
    'root@geoffcloud',
    'podman exec imp-host impz list --builders',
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

  createStubImpzHost(ctx.directory, { version: 9 });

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
