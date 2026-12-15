import { expect, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { measureDirectorySize } from './measure-directory-size.ts';

async function setupTest() {
  const root = await mkdtemp(join(tmpdir(), 'git-mirror-size-'));

  onTestFinished(() => rm(root, { recursive: true, force: true }));

  return { root };
}

test('#measureDirectorySize sums the files of a tree', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.root, 'a', 'b'), { recursive: true });
  await writeFile(join(ctx.root, 'one'), 'x'.repeat(10));
  await writeFile(join(ctx.root, 'a', 'two'), 'x'.repeat(20));
  await writeFile(join(ctx.root, 'a', 'b', 'three'), 'x'.repeat(30));

  const size = await measureDirectorySize(ctx.root);

  expect(size).toBe(60);
});

test('#measureDirectorySize gives 0 for a directory that does not exist', async () => {
  const ctx = await setupTest();
  const size = await measureDirectorySize(join(ctx.root, 'missing'));

  expect(size).toBe(0);
});
