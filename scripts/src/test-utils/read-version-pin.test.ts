import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readVersionPin } from './read-version-pin.ts';

async function setupTest() {
  const temp = createTempDir('read-version-pin-');
  const path = join(temp.path, 'versions.env');

  await writeFile(path, '# pins\nBASE_IMAGE=base@sha256:aa\nRESTIC_IMAGE=restic:1@sha256:bb\n');

  return { path };
}

test('it returns the value of a pin', async () => {
  const ctx = await setupTest();

  await expect(readVersionPin(ctx.path, 'RESTIC_IMAGE')).resolves.toBe('restic:1@sha256:bb');
});

test('it fails on a pin the file lacks', async () => {
  const ctx = await setupTest();

  await expect(readVersionPin(ctx.path, 'ATC_RELEASE')).rejects.toThrow(
    `${ctx.path} holds no ATC_RELEASE`,
  );
});
