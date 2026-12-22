import { expect, mock, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkBunPins } from './check-bun-pins.ts';
import { buildStubRepoGH } from './src/test-utils/build-stub-repo-gh.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

async function setupTest() {
  const root = await mkdtemp(join(tmpdir(), 'check-bun-pins-'));

  onTestFinished(() => rm(root, { recursive: true, force: true }));

  await mkdir(join(root, 'images', 'agent'), { recursive: true });

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return { root, printOut, printErr };
}

test('it passes when the image holds every pin, skipping a repository without one', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images', 'agent', 'Dockerfile'),
    'ARG BUN_VERSION=1.2.0\nARG BUN_OLDER_VERSION=1.1.0\nRUN for pin in "$BUN_VERSION $BUN_SHA256" "$BUN_OLDER_VERSION $BUN_OLDER_SHA256"; do :; done\n',
  );

  const stub = buildStubRunner(
    buildStubRepoGH({
      bunVersions: { alpha: '1.2.0\n', beta: 'v1.1.0\r\n', gamma: null, delta: '\n' },
    }),
  );

  const status = await checkBunPins({ ...ctx, run: stub.run });

  expect(status).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    ['the agent image holds every pinned Bun: 2 repositories\n'],
  ]);

  expect(ctx.printErr).not.toHaveBeenCalled();
});

test('it fails naming each repository whose pin the image lacks', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images', 'agent', 'Dockerfile'),
    'ARG BUN_VERSION=1.2.0\nARG NODE_VERSION=1.3.0\nRUN for pin in "$BUN_VERSION $BUN_SHA256"; do :; done\n',
  );

  const stub = buildStubRunner(
    buildStubRepoGH({ bunVersions: { alpha: '1.3.0\n', beta: '1.2.0\n' } }),
  );

  const status = await checkBunPins({ ...ctx, run: stub.run });

  expect(status).toBe(1);
  expect(ctx.printOut).not.toHaveBeenCalled();

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'zgeoff/alpha pins Bun 1.3.0, which the agent image lacks\nfix: add the version, as the Bun versions section of docs/runbooks/agent-image.md says\n',
    ],
  ]);
});

test('it passes for the checked-in agent image with a repository on Bun 1.5.0', async () => {
  const ctx = await setupTest();

  const stub = buildStubRunner(buildStubRepoGH({ bunVersions: { alpha: '1.5.0\n' } }));

  const status = await checkBunPins({ ...ctx, root: join(import.meta.dir, '..'), run: stub.run });

  expect(status).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    ['the agent image holds every pinned Bun: 1 repositories\n'],
  ]);

  expect(ctx.printErr).not.toHaveBeenCalled();
});

test('it fails for a pin whose ARG the install loop does not name', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'images', 'agent', 'Dockerfile'),
    'ARG BUN_VERSION=1.2.0\nARG BUN_NEXT_VERSION=1.3.0\n# "$BUN_NEXT_VERSION $BUN_NEXT_SHA256"\nRUN for pin in "$BUN_VERSION $BUN_SHA256"; do :; done\n',
  );

  const stub = buildStubRunner(buildStubRepoGH({ bunVersions: { alpha: '1.3.0\n' } }));

  const status = await checkBunPins({ ...ctx, run: stub.run });

  expect(status).toBe(1);
  expect(ctx.printOut).not.toHaveBeenCalled();

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [
      'zgeoff/alpha pins Bun 1.3.0, which the agent image lacks\nfix: add the version, as the Bun versions section of docs/runbooks/agent-image.md says\n',
    ],
  ]);
});

test('it fails when no repository has a pin', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.root, 'images', 'agent', 'Dockerfile'), 'ARG BUN_VERSION=1.2.0\n');

  const stub = buildStubRunner(buildStubRepoGH({ bunVersions: { alpha: null } }));

  const status = await checkBunPins({ ...ctx, run: stub.run });

  expect(status).toBe(1);
  expect(ctx.printOut).not.toHaveBeenCalled();
  expect(ctx.printErr.mock.calls).toStrictEqual([['no repository has a .bun-version\n']]);
});

test.each([
  {
    failing: 'the repository list',
    match: 'users/zgeoff/repos',
    message: 'listing the repositories failed: gh: HTTP 502\n',
  },
  {
    failing: 'a pin read',
    match: 'contents/.bun-version',
    message: 'reading the .bun-version of zgeoff/alpha failed: gh: HTTP 502\n',
  },
])('it fails when $failing answers an error', async (row) => {
  const ctx = await setupTest();

  await writeFile(join(ctx.root, 'images', 'agent', 'Dockerfile'), 'ARG BUN_VERSION=1.2.0\n');

  const stub = buildStubRunner(
    (call) =>
      call.argv.some((arg) => arg.includes(row.match))
        ? { exitCode: 1, stderr: 'gh: HTTP 502\n' }
        : undefined,
    buildStubRepoGH({ bunVersions: { alpha: '1.2.0\n' } }),
  );

  const status = await checkBunPins({ ...ctx, run: stub.run });

  expect(status).toBe(1);
  expect(ctx.printOut).not.toHaveBeenCalled();
  expect(ctx.printErr.mock.calls).toStrictEqual([[row.message]]);
});
