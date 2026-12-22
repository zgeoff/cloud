// It imports nothing outside Bun: the nixos-checks job runs scripts without node_modules.

import { readFile } from 'node:fs/promises';
import { ExitError } from './exit-error.ts';

// The image that NIX_IMAGE pins in scripts/nix-image.sh, which the host switch sources.
export async function readNixImage(path: string): Promise<string> {
  const pins = await readFile(path, 'utf8');

  const image = /^NIX_IMAGE='(?<image>[^']+)'$/mu.exec(pins)?.groups?.['image'];

  if (image === undefined) {
    throw new ExitError(1, `${path} pins no NIX_IMAGE`);
  }

  return image;
}
