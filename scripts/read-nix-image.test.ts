import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readNixImage } from './read-nix-image.ts';

test('it reads the pin beside the comments of a shell file', async () => {
  const path = join(createTempDir('read-nix-image-').path, 'pin.sh');

  await writeFile(path, "# the image\nNIX_IMAGE='example/nix:1@sha256:abc'\n");

  await expect(readNixImage(path)).resolves.toBe('example/nix:1@sha256:abc');
});

test('it fails on a file with no pin', async () => {
  const path = join(createTempDir('read-nix-image-').path, 'pin.sh');

  await writeFile(path, '# no pin\n');

  await expect(readNixImage(path)).rejects.toMatchObject({
    exitCode: 1,
    message: `${path} pins no NIX_IMAGE`,
  });
});
