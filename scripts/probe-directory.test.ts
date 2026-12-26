import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { probeDirectory } from './probe-directory.ts';

test('it finds a directory', async () => {
  const temp = createTempDir('probe-directory-');

  const found = await probeDirectory(temp.path);

  expect(found).toBeTrue();
});

test('it finds no directory at a path that holds none', async () => {
  const temp = createTempDir('probe-directory-');

  const found = await probeDirectory(join(temp.path, 'missing'));

  expect(found).toBeFalse();
});

test('it counts a file as no directory', async () => {
  const temp = createTempDir('probe-directory-');
  const path = join(temp.path, 'notes.txt');

  await writeFile(path, '');

  const found = await probeDirectory(path);

  expect(found).toBeFalse();
});
