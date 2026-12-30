import { expect, mock, test } from 'bun:test';
import { lstatSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubCall, StubHandler } from './src/test-utils/build-stub-runner.ts';
import { createStubGhReleaseDownload } from './src/test-utils/create-stub-gh-release-download.ts';
import { writePepysImageContext } from './write-pepys-image-context.ts';

// The route projection and the route check run on the real bun, and stand-ins answer the compile
// script and the deployment's pepys.
async function setupTest() {
  const temp = createTempDir('write-pepys-image-context-');
  const root = join(import.meta.dir, '..');
  const repo = join(temp.path, 'repo');
  const release = join(temp.path, 'release');
  const scratch = join(temp.path, 'tmp');
  const binary = join(release, 'pepys-host-linux-x64');
  const sums = join(release, 'SHA256SUMS');
  const pepysBin = join(repo, 'deploy', 'pepys', 'node_modules', '.bin');
  const scripts = ['check-pepys-routes.ts', 'build-pepys-route-table.ts'];

  await mkdir(join(repo, 'scripts'), { recursive: true });
  await mkdir(join(repo, 'images', 'pepys'), { recursive: true });
  await mkdir(pepysBin, { recursive: true });
  await mkdir(release);
  await mkdir(scratch);

  await Promise.all(
    scripts.map((name) => copyFile(join(import.meta.dir, name), join(repo, 'scripts', name))),
  );

  await symlink(join(root, 'node_modules'), join(repo, 'node_modules'));

  await copyFile(
    join(root, 'images', 'pepys', 'Dockerfile'),
    join(repo, 'images', 'pepys', 'Dockerfile'),
  );

  await writeFile(binary, 'host binary for tests\n');

  const hash = new Bun.CryptoHasher('sha256').update('host binary for tests\n').digest('hex');

  await writeFile(sums, `${hash}  pepys-host-linux-x64\n`);

  await writeFile(
    join(repo, 'images', 'pepys', 'versions.env'),
    `PEPYS_RELEASE=v0.4.0\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${hash}\n`,
  );

  const gh = createStubGhReleaseDownload({
    tag: 'v0.4.0',
    repo: 'zgeoff/pepys',
    assets: { 'pepys-host-linux-x64': binary, SHA256SUMS: sums },
  });

  const pepysPath = join(pepysBin, 'pepys');

  await writeFile(pepysPath, '', { mode: 0o755 });

  // the compile script, which writes one program per entry
  const runCompile = async (call: StubCall) => {
    const out = call.argv[2] ?? '';

    await copyFile(binary, join(out, 'pepys-ingest'));
    await copyFile(binary, join(out, 'pepys-api'));

    return {};
  };

  const runSearchModel = async (call: StubCall) => {
    const out = call.argv[2] ?? '';

    await mkdir(join(out, 'onnx'), { recursive: true });
    await copyFile(binary, join(out, 'onnx', 'model_quantized.onnx'));

    return {};
  };

  // the build of the deployment, which writes its consumer modules
  const runPepys = async (call: StubCall) => {
    const out = call.argv[4] ?? '';

    await mkdir(join(out, 'ledger'), { recursive: true });
    await copyFile(binary, join(out, 'ledger', '0123abcd.wasm'));
    await writeFile(join(out, 'consumers.json'), '{"consumers":[]}\n');

    return {};
  };

  const runBun = buildRealProgramHandler(['bun']);

  // the only two bun calls that reach the real bun
  const runChecks: StubHandler = (call) =>
    call.argv.slice(0, 2).join(' ') === 'bun -e' ||
    call.argv.join(' ') === 'bun scripts/check-pepys-routes.ts deploy/pepys/ingest-routes.json'
      ? runBun(call)
      : undefined;

  const context = join(temp.path, 'context');

  return {
    scratch,
    pepysPath,
    context,
    repo,
    deployment: join(repo, 'deploy', 'pepys', 'deployment.ts'),
    table: join(repo, 'deploy', 'pepys', 'ingest-routes.json'),

    // the projection of the deployment, then the route check that reads it
    check: [
      { argv: ['bun', '-e', expect.toInclude('./deploy/pepys/deployment.ts')], cwd: 'repo' },
      {
        argv: ['bun', 'scripts/check-pepys-routes.ts', 'deploy/pepys/ingest-routes.json'],
        cwd: 'repo',
      },
    ],

    // writes the context, and reports each call but the ones that check and install the binary
    writeContext: async (args: readonly string[]) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const runner = buildStubRunner(
        gh,
        (call) =>
          call.argv.slice(0, 2).join(' ') === 'bun deploy/pepys/compile-entries.ts'
            ? runCompile(call)
            : undefined,
        (call) =>
          call.argv.slice(0, 4).join(' ') === `${pepysPath} build deployment.ts --out`
            ? runPepys(call)
            : undefined,
        (call) =>
          call.argv.slice(0, 2).join(' ') === `${pepysPath} search-model`
            ? runSearchModel(call)
            : undefined,
        runChecks,
        buildRealProgramHandler(['install', 'sha256sum']),
      );

      const exitCode = await writePepysImageContext({
        args,
        repo,
        tempDirectory: scratch,
        runAttached: runner.run,
        printOut,
        printErr,
      });

      return {
        output: {
          exitCode,
          stdout: printOut.mock.calls.flat().join(''),
          stderr: printErr.mock.calls.flat().join(''),
        },
        calls: runner.calls
          .filter((call) => !['install', 'sha256sum'].includes(call.argv[0] ?? ''))
          .map((call) => ({ argv: call.argv, cwd: basename(call.options.cwd ?? '') })),
      };
    },
  };
}

test('it writes the binaries the modules the search model and the dockerfile into the context', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.deployment,
    `export const deployment = {
  plugins: [{ sources: [{ name: 'example', live: { kind: 'receive', route: '/hooks/example',
    check: { secretEnv: 'EXAMPLE_SECRET' }, reach: 'public' } }] }],
};
`,
  );

  await writeFile(
    ctx.table,
    '{"routes":[{"source":"example","route":"/hooks/example","reach":"public"}],"secretVariables":["EXAMPLE_SECRET"]}\n',
  );

  const result = await ctx.writeContext([ctx.context]);

  expect(result.output).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

  const written = readdirSync(ctx.context, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(ctx.context, join(entry.parentPath, entry.name)));

  expect(written.toSorted()).toStrictEqual([
    'Dockerfile',
    'modules/consumers.json',
    'modules/ledger/0123abcd.wasm',
    'pepys-api',
    'pepys-host',
    'pepys-ingest',
    'search-model/onnx/model_quantized.onnx',
  ]);

  expect(result.calls).toStrictEqual([
    ...ctx.check,
    {
      argv: [
        'gh',
        'release',
        'download',
        'v0.4.0',
        '-R',
        'zgeoff/pepys',
        '-p',
        'pepys-host-linux-x64',
        '-p',
        'SHA256SUMS',
        '-D',
        expect.toStartWith(join(ctx.scratch, 'tmp.')),
      ],
      cwd: '',
    },
    {
      argv: [ctx.pepysPath, 'build', 'deployment.ts', '--out', `${ctx.context}/modules`],
      cwd: 'pepys',
    },
    { argv: ['bun', 'deploy/pepys/compile-entries.ts', ctx.context], cwd: 'repo' },
    {
      argv: [ctx.pepysPath, 'search-model', `${ctx.context}/search-model`],
      cwd: 'pepys',
    },
  ]);
});

test('it stops before the download when the route table differs from the deployment', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.deployment,
    `export const deployment = {
  plugins: [{ sources: [{ name: 'example', live: { kind: 'receive', route: '/hooks/example',
    check: { secretEnv: 'EXAMPLE_SECRET' }, reach: 'public' } }] }],
};
`,
  );

  await writeFile(
    ctx.table,
    '{"routes":[{"source":"example","route":"/hooks/other","reach":"public"}],"secretVariables":["EXAMPLE_SECRET"]}\n',
  );

  const result = await ctx.writeContext([ctx.context]);

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: expect.toBeString(),
    stderr: expect.toInclude('/hooks/example'),
  });

  expect(result.calls).toStrictEqual(ctx.check);
});

test('it stops before the download when the route table leaves out a sender route', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.deployment,
    `export const deployment = {
  plugins: [{ sources: [{ name: 'example', live: { kind: 'receive', route: '/hooks/example',
    check: { secretEnv: 'EXAMPLE_SECRET' }, reach: 'public',
    senderRoutes: [{ route: '/relayed/hooks/example', sender: { kind: 'imp-identity' } }] } }] }],
};
`,
  );

  await writeFile(
    ctx.table,
    '{"routes":[{"source":"example","route":"/hooks/example","reach":"public"}],"secretVariables":["EXAMPLE_SECRET"]}\n',
  );

  const result = await ctx.writeContext([ctx.context]);

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: expect.toBeString(),
    stderr: expect.toInclude('"route": "/relayed/hooks/example"'),
  });

  expect(result.calls).toStrictEqual(ctx.check);
});

test('it stops before any step when the deployment is not installed', async () => {
  const ctx = await setupTest();

  await rm(join(ctx.repo, 'deploy', 'pepys', 'node_modules'), { recursive: true });

  const result = await ctx.writeContext([ctx.context]);

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: expect.toInclude('deploy/pepys is not installed'),
  });

  expect(result.calls).toStrictEqual([]);
  expect(lstatSync(ctx.context, { throwIfNoEntry: false })).toBeUndefined();
});

test('it refuses to run without a context folder', async () => {
  const ctx = await setupTest();
  const result = await ctx.writeContext([]);

  expect(result.output).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: write-pepys-image-context.ts <dir>\n',
  });

  expect(result.calls).toStrictEqual([]);
});

test('it refuses an empty context folder', async () => {
  const ctx = await setupTest();
  const result = await ctx.writeContext(['']);

  expect(result).toStrictEqual({
    output: {
      exitCode: 2,
      stdout: '',
      stderr: 'usage: write-pepys-image-context.ts <dir>\n',
    },
    calls: [],
  });
});
