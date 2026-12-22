import { expect, test } from 'bun:test';
import { lstatSync, readdirSync, statSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubGhReleaseDownload } from './src/test-utils/create-stub-gh-release-download.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

// A repository copy that holds the script, and a release of v0.4.0: the host binary and a
// SHA256SUMS that each test writes, which the gh stand-in downloads.
async function setupTest() {
  const temp = createTempDir('fetch-pepys-release-');
  const repo = join(temp.path, 'repo');
  const release = join(temp.path, 'release');
  const stubDirectory = join(temp.path, 'bin');
  const binary = join(release, 'pepys-host-linux-x64');
  const sums = join(release, 'SHA256SUMS');

  await mkdir(join(repo, 'scripts'), { recursive: true });
  await mkdir(join(repo, 'images', 'pepys'), { recursive: true });
  await mkdir(release);

  await copyFile(
    join(import.meta.dir, 'fetch-pepys-release.sh'),
    join(repo, 'scripts', 'fetch-pepys-release.sh'),
  );

  await writeFile(binary, 'host binary for tests\n');

  createStubGhReleaseDownload(stubDirectory, {
    tag: 'v0.4.0',
    repo: 'zgeoff/pepys',
    assets: { 'pepys-host-linux-x64': binary, SHA256SUMS: sums },
  });

  const context = join(temp.path, 'context');

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(repo, 'scripts', 'fetch-pepys-release.sh'),
    args: [context],
    commands: ['cp', 'dirname', 'grep', 'install', 'mkdir', 'mktemp', 'rm', 'sha256sum'],
    env: {},
    context,
    sums,
    pins: join(repo, 'images', 'pepys', 'versions.env'),
    hash: new Bun.CryptoHasher('sha256').update('host binary for tests\n').digest('hex'),
  };
}

test('it installs the host binary read only and executable when both checks match', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.sums, `${ctx.hash}  pepys-host-linux-x64\n`);

  await writeFile(
    ctx.pins,
    `PEPYS_RELEASE=v0.4.0\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${ctx.hash}\n`,
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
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
  ]);

  const binaryText = await Bun.file(join(ctx.context, 'pepys-host')).text();

  expect(binaryText).toBe('host binary for tests\n');
  expect(statSync(join(ctx.context, 'pepys-host')).mode & 0o7777).toBe(0o555);
  expect(readdirSync(ctx.context)).toStrictEqual(['pepys-host']);
});

test('it stops with no binary when the release sums differ', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.sums,
    '1111111111111111111111111111111111111111111111111111111111111111  pepys-host-linux-x64\n',
  );

  await writeFile(
    ctx.pins,
    `PEPYS_RELEASE=v0.4.0\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${ctx.hash}\n`,
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: expect.toInclude('FAILED'),
    stderr: expect.toBeString(),
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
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
  ]);

  expect(lstatSync(join(ctx.context, 'pepys-host'), { throwIfNoEntry: false })).toBeUndefined();
});

test('it stops with no binary when the pin differs', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.sums, `${ctx.hash}  pepys-host-linux-x64\n`);

  await writeFile(
    ctx.pins,
    'PEPYS_RELEASE=v0.4.0\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=2222222222222222222222222222222222222222222222222222222222222222\n',
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: expect.toInclude('FAILED'),
    stderr: expect.toBeString(),
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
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
  ]);

  expect(lstatSync(join(ctx.context, 'pepys-host'), { throwIfNoEntry: false })).toBeUndefined();
});

test('it refuses to run without a context folder', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.pins,
    `PEPYS_RELEASE=v0.4.0\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${ctx.hash}\n`,
  );

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: expect.toInclude('usage: fetch-pepys-release.sh <context-dir>'),
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
