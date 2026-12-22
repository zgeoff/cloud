import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { probeFilled } from './probe-filled.ts';

test.each([
  { state: 'a file with content', text: 'a line\n', isFilled: true },
  { state: 'an empty file', text: '', isFilled: false },
])('it answers $isFilled for $state', async (row) => {
  const path = join(createTempDir('probe-filled-').path, 'file');

  await writeFile(path, row.text);

  await expect(probeFilled(path)).resolves.toBe(row.isFilled);
});

test('it answers false for a missing file', async () => {
  const path = join(createTempDir('probe-filled-').path, 'missing');

  await expect(probeFilled(path)).resolves.toBeFalse();
});
