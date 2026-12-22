import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { probeFile } from './probe-file.ts';

test('it finds a regular file', async () => {
  const temp = createTempDir('probe-file-');
  const path = join(temp.path, 'notes.txt');

  await writeFile(path, '');

  const found = await probeFile(path);

  expect(found).toBeTrue();
});

test('it finds no file at a path that holds none', async () => {
  const temp = createTempDir('probe-file-');

  const found = await probeFile(join(temp.path, 'missing.txt'));

  expect(found).toBeFalse();
});

test('it counts a folder as no file', async () => {
  const temp = createTempDir('probe-file-');

  const found = await probeFile(temp.path);

  expect(found).toBeFalse();
});
