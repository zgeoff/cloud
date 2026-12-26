// It imports nothing outside Bun: the nixos-checks job runs scripts without node_modules.

import { join } from 'node:path';

// The command that pulls the image unless Docker holds it, trying a pull that the registry fails
// again, for the scripts that run Nix in the pinned image to run before their first container.
export function buildPullNixImageArgv(image: string): readonly string[] {
  return ['bash', join(import.meta.dir, 'pull-nix-image.sh'), '-i', image];
}
