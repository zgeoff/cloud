import { expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubGhReleaseDownload } from './create-stub-gh-release-download.ts';

async function setupTest() {
  const directory = createTempDir('create-stub-gh-release-download-').path;
  const source = join(directory, 'source');
  const out = join(directory, 'out');

  await writeFile(source, 'an asset\n');
  await mkdir(out);

  return { directory, source, out };
}

test('it copies each asset into the folder the call names', async () => {
  const ctx = await setupTest();

  const gh = createStubGhReleaseDownload({
    tag: 'v1.0.0',
    repo: 'example/tool',
    assets: { tool: ctx.source, sums: ctx.source },
  });

  const answer = await gh({
    argv: [...'gh release download v1.0.0 -R example/tool -p tool -p sums -D'.split(' '), ctx.out],
    stdin: '',
    options: {},
  });

  expect(answer).toStrictEqual({});

  const texts = await Promise.all(
    ['tool', 'sums'].map((name) => readFile(join(ctx.out, name), 'utf8')),
  );

  expect(texts).toStrictEqual(['an asset\n', 'an asset\n']);
});

test('it fails when it cannot copy one of several assets', async () => {
  const ctx = await setupTest();

  const gh = createStubGhReleaseDownload({
    tag: 'v1.0.0',
    repo: 'example/tool',
    assets: { tool: join(ctx.directory, 'missing'), sums: ctx.source },
  });

  const answer = await gh({
    argv: [...'gh release download v1.0.0 -R example/tool -p tool -p sums -D'.split(' '), ctx.out],
    stdin: '',
    options: {},
  });

  expect(answer).toStrictEqual({ exitCode: 1, stderr: expect.toInclude('ENOENT') });
});

test('it leaves a download of another release to the next handler', async () => {
  const ctx = await setupTest();

  const gh = createStubGhReleaseDownload({
    tag: 'v1.0.0',
    repo: 'example/tool',
    assets: { tool: ctx.source },
  });

  const answer = gh({
    argv: [
      'gh',
      'release',
      'download',
      'v2.0.0',
      '-R',
      'example/tool',
      '-p',
      'tool',
      '-D',
      ctx.out,
    ],
    stdin: '',
    options: {},
  });

  expect(answer).toBeUndefined();
});
