// The image that ships, built from the real context: its filesystem and config, and that its API
// starts with the search model; not k3s. Run it through scripts/run-image-tests.ts.
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createRunID } from '../src/test-utils/create-run-id.ts';
import { readRequiredEnv } from '../src/test-utils/read-required-env.ts';
import { registerDockerCleanup } from '../src/test-utils/register-docker-cleanup.ts';
import { runChecked } from '../src/test-utils/run-checked.ts';

interface FilesystemEntry {
  readonly mode: string;
  readonly owner: string;
  readonly path: string;
}

function setupTest() {
  const script = 'scripts/run-image-tests.ts';
  const image = readRequiredEnv('PEPYS_IMAGE', script);
  const name = `pepys-image-${readRequiredEnv('PEPYS_RUN', script)}-${createRunID()}`;
  const tree = createTempDir('pepys-image-').path;

  registerDockerCleanup({ containers: [name] });

  // one entry per entry of the image's filesystem, such as
  // { mode: '-r-xr-xr-x', owner: '0', path: 'usr/local/bin/pepys-api' }
  const readFilesystem = async () => {
    const archive = join(tree, 'filesystem.tar');

    // the image names no command, and `docker create` refuses one without; the command never runs
    await runChecked(['docker', 'create', '--name', name, image, '/nonexistent']);
    await runChecked(['docker', 'export', '-o', archive, name]);

    const listing = await runChecked(['tar', '--numeric-owner', '-tvf', archive]);

    return listing.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const fields = line.split(/\s+/u);
        const [mode = '', ids = ''] = fields;

        return { mode, owner: ids.split('/')[0] ?? '', path: fields[5] ?? '' };
      });
  };

  return { image, name, readFilesystem };
}

test('it runs as the nonroot user', async () => {
  const ctx = setupTest();

  const result = await runChecked([
    'docker',
    'image',
    'inspect',
    '--format',
    '{{.Config.User}}',
    ctx.image,
  ]);

  expect(result.stdout).toBe('nonroot\n');
});

test('it turns search by meaning on, with the telemetry of its runtime off', async () => {
  const ctx = setupTest();

  const result = await runChecked([
    'docker',
    'image',
    'inspect',
    '--format',
    '{{json .Config.Env}}',
    ctx.image,
  ]);

  const env: unknown = JSON.parse(result.stdout);

  expect(env).toIncludeAllMembers([
    'PEPYS_SEARCH_MODEL_DIR=/search-model',
    'ORT_DISABLE_TELEMETRY=1',
  ]);
});

test('it starts the API with the search model it holds', async () => {
  const ctx = setupTest();

  await runChecked([
    'docker',
    'run',
    '--detach',
    '--name',
    ctx.name,
    '--read-only',
    '--tmpfs',
    '/tmp:exec',
    '--tmpfs',
    '/store:mode=1777',
    '--env',
    'PEPYS_STORE_DIR=/store',
    ctx.image,
    'pepys-api',
  ]);

  await waitFor(
    async () => {
      const logs = await runChecked(['docker', 'logs', ctx.name]);

      expect(`${logs.stdout}${logs.stderr}`).toContain('api listening');
    },
    { timeoutMs: 15_000 },
  );
}, 20_000);

test('it holds each program as a read only executable that root owns', async () => {
  const ctx = setupTest();

  const filesystem = await ctx.readFilesystem();

  expect(
    filesystem.filter((entry) =>
      [
        'usr/local/bin/pepys-host',
        'usr/local/bin/pepys-ingest',
        'usr/local/bin/pepys-api',
      ].includes(entry.path),
    ),
  ).toIncludeSameMembers(
    ['pepys-host', 'pepys-ingest', 'pepys-api'].map((program) => ({
      mode: '-r-xr-xr-x',
      owner: '0',
      path: `usr/local/bin/${program}`,
    })),
  );
});

test('it lets the nonroot user read the modules and keeps them read only', async () => {
  const ctx = setupTest();

  const filesystem = await ctx.readFilesystem();

  // consumers.json and at least one module, each owned by root and readable by everyone
  expect(filesystem).toContainEqual({
    mode: '-r--r--r--',
    owner: '0',
    path: 'modules/consumers.json',
  });

  expect(filesystem).toSatisfyAny(
    (entry: FilesystemEntry) =>
      entry.mode === '-r--r--r--' && entry.owner === '0' && /^modules\/.+\.wasm$/u.test(entry.path),
  );

  // no entry under modules/ belongs to another user, and none has a write bit
  expect(
    filesystem.filter(
      (entry) =>
        entry.path.startsWith('modules/') &&
        entry.path !== 'modules/' &&
        (entry.owner !== '0' || [2, 5, 8].some((index) => entry.mode[index] === 'w')),
    ),
  ).toStrictEqual([]);
});
