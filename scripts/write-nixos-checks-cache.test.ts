import { expect, mock, test } from 'bun:test';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import type { StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { createStubChecksDocker } from './src/test-utils/create-stub-checks-docker.ts';
import type { WriteNixOSChecksCacheOptions } from './write-nixos-checks-cache.ts';
import { writeNixOSChecksCache } from './write-nixos-checks-cache.ts';

// The empty GITHUB_OUTPUT the runner provides.
async function setupTest() {
  const temp = createTempDir('write-nixos-checks-cache-');
  const output = join(temp.path, 'output');

  await writeFile(output, '');

  const pin = await Bun.file(join(import.meta.dir, 'nix-image.sh')).text();

  const image = pin.split("NIX_IMAGE='")[1]?.split("'")[0] ?? '';
  const restored = join(temp.path, 'restored');
  const cache = join(temp.path, 'cache');
  const derivations = join(temp.path, 'derivations');

  return {
    output,
    derivations,
    restored,
    cache,

    // the two calls that read the closure
    reads: [
      [
        'docker',
        'run',
        '--rm',
        '-v',
        'cloud-nixos-checks-store:/nix',
        image,
        'nix-store',
        '-qR',
        '--include-outputs',
        '/nix/store/00000000000000000000000000000000-lantern-check.drv',
      ],
      [
        'docker',
        'run',
        '--rm',
        '-i',
        '-v',
        'cloud-nixos-checks-store:/nix',
        image,
        'nix',
        '--extra-experimental-features',
        'nix-command',
        'path-info',
        '--json',
        '--stdin',
      ],
    ],
    image,

    run: async (docker: StubHandler, given: Partial<WriteNixOSChecksCacheOptions> = {}) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();
      const runner = buildStubRunner(docker, buildRealProgramHandler(['du', 'mv']));

      const exitCode = await writeNixOSChecksCache({
        args: [derivations, restored, cache],
        githubOutput: output,
        nixImagePath: join(import.meta.dir, 'nix-image.sh'),
        volume: '',
        maxMB: '',
        runAttached: runner.run,
        printOut,
        printErr,
        ...given,
      });

      return {
        output: {
          exitCode,
          stdout: printOut.mock.calls.flat().join(''),
          stderr: printErr.mock.calls.flat().join(''),
        },
        calls: runner.calls.filter((call) => call.argv[0] === 'docker').map((call) => call.argv),
      };
    },
  };
}

test('it caches and lists the outputs that cache nixos org did not sign', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.derivations,
    '/nix/store/00000000000000000000000000000000-lantern-check.drv\n',
  );

  const closure = [
    '/nix/store/00000000000000000000000000000000-lantern-check.drv',
    '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel',
    '/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-glibc',
    '/nix/store/cccccccccccccccccccccccccccccccc-lantern-check',
    '',
  ].join('\n');

  // the shape nix 2.35.2's `nix path-info --json` prints: the kernel built here is unsigned, glibc
  // came signed from cache.nixos.org, and the check came unsigned from an earlier run's cache. The
  // kernel references glibc, which the cache needs a narinfo for during the copy
  const pathInfo = [
    '{"/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel":{"narHash":"sha256-IlLUt4yU6Mes5OMxe3i9/mS8jjlwpk620vfCpEPAw/w=","narSize":120,"references":["/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-glibc"],"signatures":[],"ultimate":true},',
    ' "/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-glibc":{"narHash":"sha256-6bxJTBkLnsFj4K3gXHcI8ZAxwSKfgD6cTUHlwmpTVSs=","narSize":240,"references":[],"signatures":["cache.nixos.org-1:c2lnbmF0dXJl"],"ultimate":false},',
    ' "/nix/store/cccccccccccccccccccccccccccccccc-lantern-check":{"narHash":"sha256-ANwP7nl3mMsVNAy23Y3qgNEDqHddtM4jDRVJhyOsnyk=","narSize":360,"references":["/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel","/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-glibc"],"signatures":null,"ultimate":false}}',
    '',
  ].join('\n');

  // an older cache, restored where actions/cache restores it
  await mkdir(ctx.restored);

  await writeFile(
    join(ctx.restored, 'paths'),
    '/nix/store/dddddddddddddddddddddddddddddddd-lantern-kernel\n',
  );

  await writeFile(
    join(ctx.restored, 'dddddddddddddddddddddddddddddddd.narinfo'),
    'StorePath: /nix/store/dddddddddddddddddddddddddddddddd-lantern-kernel\n',
  );

  const docker = createStubChecksDocker({ closure, pathInfo });

  const result = await ctx.run(docker);

  expect(result.output).toStrictEqual({
    exitCode: 0,
    stdout: expect.toSatisfy((text: string) =>
      /^The cache holds 2 paths in [0-9]+ MB\.\n$/u.test(text),
    ),
    stderr: '',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('saved=true\n');
  expect(lstatSync(ctx.cache, { throwIfNoEntry: false })).toBeUndefined();

  const pathsText = await Bun.file(join(ctx.restored, 'paths')).text();

  expect(pathsText).toBe(
    '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel\n/nix/store/cccccccccccccccccccccccccccccccc-lantern-check\n',
  );

  expect(readdirSync(ctx.restored).toSorted()).toStrictEqual([
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.narinfo',
    'cccccccccccccccccccccccccccccccc.narinfo',
    'nix-cache-info',
    'paths',
  ]);

  expect(result.calls).toStrictEqual([
    ...ctx.reads,
    [
      'docker',
      'run',
      '--rm',
      '-i',
      '-v',
      'cloud-nixos-checks-store:/nix',
      '-v',
      `${ctx.cache}:/cache`,
      ctx.image,
      'nix',
      '--extra-experimental-features',
      'nix-command',
      'copy',
      '--no-recursive',
      '--stdin',
      '--to',
      'file:///cache?compression=zstd',
    ],
  ]);
});

test('it does not save again the paths the restored cache lists', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.derivations,
    '/nix/store/00000000000000000000000000000000-lantern-check.drv\n',
  );

  const closure = '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel\n';

  const pathInfo =
    '{"/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel":{"signatures":[]}}\n';

  await mkdir(ctx.restored);

  await writeFile(
    join(ctx.restored, 'paths'),
    '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel\n',
  );

  const docker = createStubChecksDocker({ closure, pathInfo });

  const result = await ctx.run(docker);

  expect(result.output).toStrictEqual({
    exitCode: 0,
    stdout: 'The cache holds the paths this build needed, so it was not saved again.\n',
    stderr: '',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('saved=false\n');
  expect(result.calls).toStrictEqual(ctx.reads);
});

test('it does not save a cache over its cap', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.derivations,
    '/nix/store/00000000000000000000000000000000-lantern-check.drv\n',
  );

  const closure = '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel\n';

  const pathInfo =
    '{"/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel":{"signatures":[]}}\n';

  const docker = createStubChecksDocker({ closure, pathInfo });

  // du rounds any file up to a whole megabyte, so a cap of 0 holds no cache
  const result = await ctx.run(docker, { maxMB: '0' });

  expect(result.output).toStrictEqual({
    exitCode: 0,
    stdout: 'The cache came to 1 MB, over its cap of 0 MB, so it was not saved.\n',
    stderr: '',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('saved=false\n');

  expect(result.calls).toStrictEqual([
    ...ctx.reads,
    [
      'docker',
      'run',
      '--rm',
      '-i',
      '-v',
      'cloud-nixos-checks-store:/nix',
      '-v',
      `${ctx.cache}:/cache`,
      ctx.image,
      'nix',
      '--extra-experimental-features',
      'nix-command',
      'copy',
      '--no-recursive',
      '--stdin',
      '--to',
      'file:///cache?compression=zstd',
    ],
  ]);

  expect(existsSync(ctx.restored)).toBeFalse();
});

test('it refuses a cache folder that already exists', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.derivations,
    '/nix/store/00000000000000000000000000000000-lantern-check.drv\n',
  );

  await mkdir(ctx.cache);

  const docker = createStubChecksDocker();

  const result = await ctx.run(docker);

  expect(result.output).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: write-nixos-checks-cache.ts <derivations> <restored> <dir>, a folder that does not exist yet\n',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');
  expect(result.calls).toStrictEqual([]);
});

test('it gives the copy a narinfo for a signed reference, from the array an earlier nix prints', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.derivations,
    '/nix/store/00000000000000000000000000000000-lantern-check.drv\n',
  );

  const kernel = '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel';
  const glibc = '/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-glibc';

  const pathInfo = JSON.stringify([
    { path: kernel, narHash: 'sha256-k', narSize: 1, references: [glibc], signatures: [] },
    {
      path: glibc,
      narHash: 'sha256-g',
      narSize: 240,
      references: [glibc],
      signatures: ['cache.nixos.org-1:c2ln'],
    },
  ]);

  const seen: string[] = [];
  const answers = createStubChecksDocker({ closure: `${kernel}\n${glibc}\n`, pathInfo });

  const result = await ctx.run(async (call) => {
    if (call.argv.includes('copy')) {
      const standIn = Bun.file(join(ctx.cache, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.narinfo'));

      const text = await standIn.text();

      seen.push(text, call.stdin);

      return {};
    }

    return answers(call);
  });

  expect(result.output).toStrictEqual({
    exitCode: 0,
    stdout: expect.toStartWith('The cache holds 1 paths in '),
    stderr: '',
  });

  expect(seen).toStrictEqual([
    `StorePath: ${glibc}\nURL: nar/none\nCompression: none\nNarHash: sha256-g\nNarSize: 240\nReferences: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-glibc\n`,
    `${kernel}\n`,
  ]);

  expect(readdirSync(ctx.restored)).toStrictEqual(['paths']);
});

test('it refuses to run without the step output file', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(createStubChecksDocker(), { githubOutput: '' });

  expect(result).toStrictEqual({
    output: {
      exitCode: 1,
      stdout: '',
      stderr: 'write-nixos-checks-cache: GITHUB_OUTPUT: parameter null or not set\n',
    },
    calls: [],
  });
});

test('it saves nothing and passes on the exit code when nix cannot copy', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.derivations,
    '/nix/store/00000000000000000000000000000000-lantern-check.drv\n',
  );

  const answers = createStubChecksDocker({
    closure: '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel\n',
    pathInfo: '{"/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel":{"signatures":[]}}\n',
  });

  const result = await ctx.run((call) =>
    call.argv.includes('copy') ? { exitCode: 7, stderr: 'error: disk full\n' } : answers(call),
  );

  expect(result.output).toStrictEqual({ exitCode: 7, stdout: '', stderr: 'error: disk full\n' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');
  expect(existsSync(ctx.restored)).toBeFalse();
});
