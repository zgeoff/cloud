import { expect, test } from 'bun:test';
import { lstatSync, readdirSync } from 'node:fs';
import { chmod, copyFile, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubGhReleaseDownload } from './src/test-utils/create-stub-gh-release-download.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';
import { toShellArg } from './to-shell-arg.ts';

// The bun stand-in runs -e and the route check on the real bun, and fakes the compile script. The
// deployment's pepys hands its call to a stand-in beside the others, so one log holds every call.
async function setupTest() {
  const temp = createTempDir('write-pepys-image-context-');
  const root = join(import.meta.dir, '..');
  const repo = join(temp.path, 'repo');
  const release = join(temp.path, 'release');
  const stubDirectory = join(temp.path, 'bin');
  const binary = join(release, 'pepys-host-linux-x64');
  const sums = join(release, 'SHA256SUMS');
  const pepysBin = join(repo, 'deploy', 'pepys', 'node_modules', '.bin');

  const scripts = [
    'write-pepys-image-context.sh',
    'fetch-pepys-release.sh',
    'check-pepys-routes.ts',
    'build-pepys-route-table.ts',
  ];

  await mkdir(join(repo, 'scripts'), { recursive: true });
  await mkdir(join(repo, 'images', 'pepys'), { recursive: true });
  await mkdir(pepysBin, { recursive: true });
  await mkdir(release);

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

  createStubGhReleaseDownload(stubDirectory, {
    tag: 'v0.4.0',
    repo: 'zgeoff/pepys',
    assets: { 'pepys-host-linux-x64': binary, SHA256SUMS: sums },
  });

  createStubBin(stubDirectory, 'bun', {
    script: [
      '#!/bin/sh',
      'case "$1" in',
      `  -e | scripts/check-pepys-routes.ts) exec ${toShellArg(process.execPath)} "$@" ;;`,
      'esac',
      'if [ "$#" = 2 ] && [ "$1" = deploy/pepys/compile-entries.ts ]; then',
      '  echo program > "$2/pepys-ingest"',
      '  echo program > "$2/pepys-api"',
      'else',
      '  echo "unexpected: $*" >&2',
      '  exit 97',
      'fi',
      '',
    ].join('\n'),

    // the route check's call is logged once its stdin ends, so after the call that feeds it
    recordStdin: true,
  });

  const pepys = createStubBin(stubDirectory, 'pepys', {
    script: [
      '#!/bin/sh',
      '[ "$1 $2 $3" = "build deployment.ts --out" ] || exit 97',
      'mkdir -p "$4/ledger"',
      'echo module > "$4/ledger/0123abcd.wasm"',
      `echo '{"consumers":[]}' > "$4/consumers.json"`,
      '',
    ].join('\n'),
  });

  await writeFile(join(pepysBin, 'pepys'), `#!/bin/sh\nexec ${toShellArg(pepys.path)} "$@"\n`);
  await chmod(join(pepysBin, 'pepys'), 0o755);

  const context = join(temp.path, 'context');

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(repo, 'scripts', 'write-pepys-image-context.sh'),
    args: [context],
    commands: ['bash', 'cp', 'dirname', 'grep', 'install', 'mkdir', 'mktemp', 'rm', 'sha256sum'],
    env: {},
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
  };
}

test('it writes the binaries the modules and the dockerfile into the context', async () => {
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

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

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
  ]);

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: basename(call.cwd),
    })),
  ).toStrictEqual([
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
        expect.toStartWith(join(ctx.tempDirectory, 'tmp', 'tmp.')),
      ],
      cwd: 'repo',
    },
    {
      argv: ['pepys', 'build', 'deployment.ts', '--out', `${ctx.context}/modules`],
      cwd: 'pepys',
    },
    { argv: ['bun', 'deploy/pepys/compile-entries.ts', ctx.context], cwd: 'repo' },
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

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: expect.toBeString(),
    stderr: expect.toInclude('/hooks/example'),
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: basename(call.cwd),
    })),
  ).toStrictEqual(ctx.check);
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

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: expect.toBeString(),
    stderr: expect.toInclude('"route": "/relayed/hooks/example"'),
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: basename(call.cwd),
    })),
  ).toStrictEqual(ctx.check);
});

test('it stops before any step when the deployment is not installed', async () => {
  const ctx = await setupTest();

  await rm(join(ctx.repo, 'deploy', 'pepys', 'node_modules'), { recursive: true });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: expect.toInclude('deploy/pepys is not installed'),
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
  expect(lstatSync(ctx.context, { throwIfNoEntry: false })).toBeUndefined();
});

test('it refuses to run without a context folder', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: write-pepys-image-context.sh <dir>\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
