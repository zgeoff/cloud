import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildStubReleaseCurl } from './build-stub-release-curl.ts';
import { buildStubRunner } from './build-stub-runner.ts';

async function setupTest() {
  const temp = createTempDir('build-stub-release-curl-');
  const served = join(temp.path, 'served');
  const downloads = join(temp.path, 'downloads');

  await mkdir(served);
  await mkdir(downloads);

  return { served, downloads, stub: buildStubRunner(buildStubReleaseCurl(served)) };
}

test('it prints a served file for -fsSL', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.served, 'sums.txt'), 'abc  file\n');

  const result = await ctx.stub.run([
    'curl',
    '-fsSL',
    '--retry',
    '4',
    '--retry-connrefused',
    'https://get.pulumi.com/releases/sdk/sums.txt',
  ]);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from('abc  file\n'),
    stderr: Buffer.from(''),
    timedOut: false,
  });
});

test('it writes a served file into the cwd for -fsSLO', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.served, 'release.tar.gz'), 'archive');

  const result = await ctx.stub.run(
    [
      'curl',
      '-fsSLO',
      '--retry',
      '4',
      '--retry-connrefused',
      'https://get.pulumi.com/releases/sdk/release.tar.gz',
    ],
    {
      cwd: ctx.downloads,
    },
  );

  const downloaded = await Bun.file(join(ctx.downloads, 'release.tar.gz')).text();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from(''),
    stderr: Buffer.from(''),
    timedOut: false,
  });

  expect(downloaded).toBe('archive');
});

test('it exits 22 for a file it does not serve', async () => {
  const ctx = await setupTest();

  const result = await ctx.stub.run([
    'curl',
    '-fsSL',
    '--retry',
    '4',
    '--retry-connrefused',
    'https://get.pulumi.com/releases/sdk/missing',
  ]);

  expect(result).toStrictEqual({
    exitCode: 22,
    stdout: Buffer.from(''),
    stderr: Buffer.from('curl: (22) The requested URL returned error: 404\n'),
    timedOut: false,
  });
});

test('it fails closed for another URL', async () => {
  const ctx = await setupTest();

  const result = await ctx.stub.run([
    'curl',
    '-fsSL',
    '--retry',
    '4',
    '--retry-connrefused',
    'https://example.test/file',
  ]);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: Buffer.from(''),
    stderr: Buffer.from(
      'unexpected: ["curl","-fsSL","--retry","4","--retry-connrefused","https://example.test/file"]\n',
    ),
    timedOut: false,
  });
});

test('it fails closed for a download that does not retry', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.served, 'sums.txt'), 'abc  file\n');

  const result = await ctx.stub.run([
    'curl',
    '-fsSL',
    'https://get.pulumi.com/releases/sdk/sums.txt',
  ]);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: Buffer.from(''),
    stderr: Buffer.from(
      'unexpected: ["curl","-fsSL","https://get.pulumi.com/releases/sdk/sums.txt"]\n',
    ),
    timedOut: false,
  });
});
