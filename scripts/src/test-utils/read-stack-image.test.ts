import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readStackImage } from './read-stack-image.ts';

async function setupTest() {
  const temp = createTempDir('read-stack-image-');
  const path = join(temp.path, 'Pulumi.case.yaml');

  await writeFile(path, 'config:\n  case:app:\n    image: app:1@sha256:aa\n');

  return { path };
}

test('it returns the image a section pins', async () => {
  const ctx = await setupTest();

  await expect(readStackImage(ctx.path, 'case:app', 'image')).resolves.toBe('app:1@sha256:aa');
});

test('it fails on a section the file lacks', async () => {
  const ctx = await setupTest();

  await expect(readStackImage(ctx.path, 'case:other', 'image')).rejects.toThrow();
});
