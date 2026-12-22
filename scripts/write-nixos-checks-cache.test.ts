import { expect, test } from 'bun:test';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubChecksDocker } from './src/test-utils/create-stub-checks-docker.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

// The empty GITHUB_OUTPUT the runner provides, and the files the docker stand-in answers from.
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
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'write-nixos-checks-cache.sh'),
    args: [derivations, restored, cache],
    commands: [
      'base64',
      'cat',
      'cmp',
      'cp',
      'cut',
      'dirname',
      'du',
      'grep',
      'jq',
      'mkdir',
      'mktemp',
      'mv',
      'realpath',
      'rm',
      'sort',
      'wc',
    ],
    env: { GITHUB_OUTPUT: output },
    output,
    derivations,
    restored,
    cache,
    closureFile: join(temp.path, 'closure'),
    pathInfoFile: join(temp.path, 'path-info'),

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
  };
}

test('it caches and lists the outputs that cache nixos org did not sign', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.derivations,
    '/nix/store/00000000000000000000000000000000-lantern-check.drv\n',
  );

  await writeFile(
    ctx.closureFile,
    [
      '/nix/store/00000000000000000000000000000000-lantern-check.drv',
      '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel',
      '/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-glibc',
      '/nix/store/cccccccccccccccccccccccccccccccc-lantern-check',
      '',
    ].join('\n'),
  );

  // the shape nix 2.35.2's `nix path-info --json` prints: the kernel built here is unsigned, glibc
  // came signed from cache.nixos.org, and the check came unsigned from an earlier run's cache. The
  // kernel references glibc, which the cache needs a narinfo for during the copy
  await writeFile(
    ctx.pathInfoFile,
    [
      '{"/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel":{"narHash":"sha256-IlLUt4yU6Mes5OMxe3i9/mS8jjlwpk620vfCpEPAw/w=","narSize":120,"references":["/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-glibc"],"signatures":[],"ultimate":true},',
      ' "/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-glibc":{"narHash":"sha256-6bxJTBkLnsFj4K3gXHcI8ZAxwSKfgD6cTUHlwmpTVSs=","narSize":240,"references":[],"signatures":["cache.nixos.org-1:c2lnbmF0dXJl"],"ultimate":false},',
      ' "/nix/store/cccccccccccccccccccccccccccccccc-lantern-check":{"narHash":"sha256-ANwP7nl3mMsVNAy23Y3qgNEDqHddtM4jDRVJhyOsnyk=","narSize":360,"references":["/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel","/nix/store/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-glibc"],"signatures":null,"ultimate":false}}',
      '',
    ].join('\n'),
  );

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

  createStubChecksDocker(ctx.stubDirectory, {
    closureFile: ctx.closureFile,
    pathInfoFile: ctx.pathInfoFile,
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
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

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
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

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it does not save again the paths the restored cache lists', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.derivations,
    '/nix/store/00000000000000000000000000000000-lantern-check.drv\n',
  );

  await writeFile(ctx.closureFile, '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel\n');

  await writeFile(
    ctx.pathInfoFile,
    '{"/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel":{"signatures":[]}}\n',
  );

  await mkdir(ctx.restored);

  await writeFile(
    join(ctx.restored, 'paths'),
    '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel\n',
  );

  createStubChecksDocker(ctx.stubDirectory, {
    closureFile: ctx.closureFile,
    pathInfoFile: ctx.pathInfoFile,
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'The cache holds the paths this build needed, so it was not saved again.\n',
    stderr: '',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('saved=false\n');

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual(ctx.reads);
});

test('it does not save a cache over its cap', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.derivations,
    '/nix/store/00000000000000000000000000000000-lantern-check.drv\n',
  );

  await writeFile(ctx.closureFile, '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel\n');

  await writeFile(
    ctx.pathInfoFile,
    '{"/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-lantern-kernel":{"signatures":[]}}\n',
  );

  createStubChecksDocker(ctx.stubDirectory, {
    closureFile: ctx.closureFile,
    pathInfoFile: ctx.pathInfoFile,
  });

  // du rounds any file up to a whole megabyte, so a cap of 0 holds no cache
  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, NIXOS_CHECKS_CACHE_MAX_MB: '0' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'The cache came to 1 MB, over its cap of 0 MB, so it was not saved.\n',
    stderr: '',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('saved=false\n');

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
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

  createStubChecksDocker(ctx.stubDirectory);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: write-nixos-checks-cache.sh <derivations> <restored> <dir>, a folder that does not exist yet\n',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');
  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
