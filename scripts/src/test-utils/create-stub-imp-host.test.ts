import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubImpHost } from './create-stub-imp-host.ts';

function setupTest() {
  const temp = createTempDir('create-stub-imp-host-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(temp.path, 'run.sh'),
    args: [],
    commands: ['bash', 'sh'],
    env: {},
  };
}

test('it runs a command for imp-host against the impz it is given, and records the call', async () => {
  const ctx = setupTest();
  const host = createStubImpHost(ctx.stubDirectory, { impz: 'info) echo "at $(date)" ;;' });

  await writeFile(
    ctx.script,
    `ssh -o BatchMode=yes root@geoffcloud "podman exec imp-host sh -c 'impz info --json'"\n`,
  );

  const result = await runBashScript(ctx);

  expect({ result, calls: host.readImpzCalls() }).toStrictEqual({
    result: { exitCode: 0, stdout: 'at 1700000000\n', stderr: '' },
    calls: ['info --json'],
  });
});

test('it refuses an impz command that it is not given', async () => {
  const ctx = setupTest();

  createStubImpHost(ctx.stubDirectory, { impz: 'info) exit 0 ;;' });

  await writeFile(
    ctx.script,
    'ssh -o BatchMode=yes root@geoffcloud "podman exec imp-host impz create"\n',
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'impz: unknown command create (see impz --help)\n',
  });
});

test('it refuses in JSON when it knows create', async () => {
  const ctx = setupTest();

  createStubImpHost(ctx.stubDirectory, { impz: 'create) exit 0 ;;' });

  await writeFile(
    ctx.script,
    'ssh -o BatchMode=yes root@geoffcloud "podman exec imp-host impz new"\n',
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: '{"error":{"kind":"usage","message":"unknown command new (see impz --help)"}}\n',
  });
});

test('it prints the page sizes it is given for a read of the imp folders', async () => {
  const ctx = setupTest();

  createStubImpHost(ctx.stubDirectory, { impz: 'info) exit 0 ;;', pages: 'imp_1 4K 2M\n' });

  await writeFile(
    ctx.script,
    `ssh -o BatchMode=yes root@geoffcloud "podman exec imp-host sh -c 'cd /var/lib/imp/imps && ls'"\n`,
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'imp_1 4K 2M\n', stderr: '' });
});
