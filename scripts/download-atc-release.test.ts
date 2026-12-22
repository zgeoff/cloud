import { expect, mock, test } from 'bun:test';
import { statSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { downloadATCRelease } from './download-atc-release.ts';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { createStubGhReleaseDownload } from './src/test-utils/create-stub-gh-release-download.ts';

// A release whose binary and SHA256SUMS the gh stand-in downloads, and the pins of that release.
async function setupTest() {
  const directory = createTempDir('download-atc-release-').path;
  const scratch = join(directory, 'tmp');
  const binary = join(directory, 'binary');
  const sums = join(directory, 'sums');
  const pinsPath = join(directory, 'versions.env');

  const hash = new Bun.CryptoHasher('sha256').update('gateway for tests\n').digest('hex');

  await mkdir(scratch);
  await writeFile(binary, 'gateway for tests\n');
  await writeFile(sums, `${hash}  atc-gateway-linux-x64\n`);

  await writeFile(
    pinsPath,
    `ATC_RELEASE=@zgeoff/atc@1.2.3\nATC_ASSET=atc-gateway-linux-x64\nATC_ASSET_SHA256=${hash}\n`,
  );

  const gh = createStubGhReleaseDownload({
    tag: '@zgeoff/atc@1.2.3',
    repo: 'zgeoff/atc',
    assets: { 'atc-gateway-linux-x64': binary, SHA256SUMS: sums },
  });

  return {
    context: join(directory, 'context'),
    download: async (args: readonly string[]) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();
      const runner = buildStubRunner(gh, buildRealProgramHandler(['install', 'sha256sum']));

      const exitCode = await downloadATCRelease({
        args,
        pinsPath,
        tempDirectory: scratch,
        runAttached: runner.run,
        printOut,
        printErr,
      });

      return {
        exitCode,
        stdout: printOut.mock.calls.flat().join(''),
        stderr: printErr.mock.calls.flat().join(''),
      };
    },
  };
}

test('it installs the gateway binary read only and executable when both checks match', async () => {
  const ctx = await setupTest();
  const result = await ctx.download([ctx.context]);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: expect.toSatisfy((text: string) =>
      /^atc-gateway-linux-x64: OK\n\/.*\/atc-gateway-linux-x64: OK\n$/u.test(text),
    ),
    stderr: '',
  });

  const text = await readFile(join(ctx.context, 'atc-gateway'), 'utf8');

  expect(text).toBe('gateway for tests\n');
  expect(statSync(join(ctx.context, 'atc-gateway')).mode & 0o7777).toBe(0o555);
});

test('it refuses to run without a context folder', async () => {
  const ctx = await setupTest();
  const result = await ctx.download([]);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'download-atc-release: 1: usage: download-atc-release.ts <context-dir>\n',
  });
});
