import { expect, mock, test } from 'bun:test';
import { lstatSync, readdirSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { downloadPepysRelease } from './download-pepys-release.ts';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { createStubGhReleaseDownload } from './src/test-utils/create-stub-gh-release-download.ts';

// A release of v0.4.0, which the gh stand-in downloads: the host binary and the SHA256SUMS that each
// test writes.
async function setupTest() {
  const temp = createTempDir('fetch-pepys-release-');
  const release = join(temp.path, 'release');
  const scratch = join(temp.path, 'tmp');
  const binary = join(release, 'pepys-host-linux-x64');
  const sums = join(release, 'SHA256SUMS');

  await mkdir(release);
  await mkdir(scratch);

  const gh = createStubGhReleaseDownload({
    tag: 'v0.4.0',
    repo: 'zgeoff/pepys',
    assets: { 'pepys-host-linux-x64': binary, SHA256SUMS: sums },
  });

  const context = join(temp.path, 'context');
  const pins = join(temp.path, 'versions.env');

  return {
    scratch,
    context,
    binary,
    sums,
    pins,

    // runs the download, and reports the gh calls it made
    download: async (args: readonly string[]) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();
      const runner = buildStubRunner(gh, buildRealProgramHandler(['install', 'sha256sum']));

      const exitCode = await downloadPepysRelease({
        args,
        pinsPath: pins,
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
        calls: runner.calls.map((call) => call.argv).filter((argv) => argv[0] === 'gh'),
      };
    },
  };
}

test('it installs the host binary read only and executable when both checks match', async () => {
  const ctx = await setupTest();

  const hash = new Bun.CryptoHasher('sha256').update('host binary for tests\n').digest('hex');

  await writeFile(ctx.binary, 'host binary for tests\n');
  await writeFile(ctx.sums, `${hash}  pepys-host-linux-x64\n`);

  await writeFile(
    ctx.pins,
    `PEPYS_RELEASE=v0.4.0\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${hash}\n`,
  );

  const result = await ctx.download([ctx.context]);

  expect(result.output).toStrictEqual({
    exitCode: 0,
    stdout: expect.toSatisfy((text: string) =>
      /^pepys-host-linux-x64: OK\n\/.*\/pepys-host-linux-x64: OK\n$/u.test(text),
    ),
    stderr: '',
  });

  expect(result.calls).toStrictEqual([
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
      expect.toStartWith(join(ctx.scratch, 'tmp.')),
    ],
  ]);

  const binaryText = await Bun.file(join(ctx.context, 'pepys-host')).text();

  expect(binaryText).toBe('host binary for tests\n');
  expect(statSync(join(ctx.context, 'pepys-host')).mode & 0o7777).toBe(0o555);
  expect(readdirSync(ctx.context)).toStrictEqual(['pepys-host']);
  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it stops with no binary when the release sums differ', async () => {
  const ctx = await setupTest();

  const hash = new Bun.CryptoHasher('sha256').update('host binary for tests\n').digest('hex');

  await writeFile(ctx.binary, 'host binary for tests\n');

  await writeFile(
    ctx.sums,
    '1111111111111111111111111111111111111111111111111111111111111111  pepys-host-linux-x64\n',
  );

  await writeFile(
    ctx.pins,
    `PEPYS_RELEASE=v0.4.0\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${hash}\n`,
  );

  const result = await ctx.download([ctx.context]);

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: expect.toInclude('FAILED'),
    stderr: expect.toBeString(),
  });

  expect(result.calls).toStrictEqual([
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
      expect.toStartWith(join(ctx.scratch, 'tmp.')),
    ],
  ]);

  expect(lstatSync(join(ctx.context, 'pepys-host'), { throwIfNoEntry: false })).toBeUndefined();
  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it stops with no binary when the pin differs', async () => {
  const ctx = await setupTest();

  const hash = new Bun.CryptoHasher('sha256').update('host binary for tests\n').digest('hex');

  await writeFile(ctx.binary, 'host binary for tests\n');
  await writeFile(ctx.sums, `${hash}  pepys-host-linux-x64\n`);

  await writeFile(
    ctx.pins,
    'PEPYS_RELEASE=v0.4.0\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=2222222222222222222222222222222222222222222222222222222222222222\n',
  );

  const result = await ctx.download([ctx.context]);

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: expect.toInclude('FAILED'),
    stderr: expect.toBeString(),
  });

  expect(result.calls).toStrictEqual([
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
      expect.toStartWith(join(ctx.scratch, 'tmp.')),
    ],
  ]);

  expect(lstatSync(join(ctx.context, 'pepys-host'), { throwIfNoEntry: false })).toBeUndefined();
  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it refuses to run without a context folder', async () => {
  const ctx = await setupTest();

  const hash = new Bun.CryptoHasher('sha256').update('host binary for tests\n').digest('hex');

  await writeFile(ctx.binary, 'host binary for tests\n');

  await writeFile(
    ctx.pins,
    `PEPYS_RELEASE=v0.4.0\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${hash}\n`,
  );

  const result = await ctx.download([]);

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'download-pepys-release: 1: usage: download-pepys-release.ts <context-dir>\n',
  });

  expect(result.calls).toStrictEqual([]);
});

test('it stops with no binary when the release sums name no such asset', async () => {
  const ctx = await setupTest();

  const hash = new Bun.CryptoHasher('sha256').update('host binary for tests\n').digest('hex');

  await writeFile(ctx.binary, 'host binary for tests\n');
  await writeFile(ctx.sums, `${hash}  another-asset\n`);

  await writeFile(
    ctx.pins,
    `PEPYS_RELEASE=v0.4.0\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${hash}\n`,
  );

  const result = await ctx.download([ctx.context]);

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: expect.toInclude('no properly formatted'),
  });

  expect(lstatSync(ctx.context, { throwIfNoEntry: false })).toBeUndefined();
});

test('it passes on the exit code and the message of a failed download', async () => {
  const ctx = await setupTest();

  const hash = new Bun.CryptoHasher('sha256').update('host binary for tests\n').digest('hex');

  await writeFile(ctx.binary, 'host binary for tests\n');
  await writeFile(ctx.sums, '');

  await writeFile(
    ctx.pins,
    `PEPYS_RELEASE=v0.9.9\nPEPYS_HOST_ASSET=pepys-host-linux-x64\nPEPYS_HOST_ASSET_SHA256=${hash}\n`,
  );

  const result = await ctx.download([ctx.context]);

  expect(result.output).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: expect.toStartWith('unexpected: ["gh","release","download","v0.9.9"'),
  });

  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});
