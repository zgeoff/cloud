// It imports nothing outside Bun: the nixos-checks job runs scripts without node_modules.

import { join } from 'node:path';

// The command that pulls the image unless Docker holds it, trying a pull that the registry fails
// again, for a script to run before its first container or its build on a pinned base.
export function buildPullImageArgv(image: string): readonly string[] {
  return ['bash', join(import.meta.dir, 'pull-image.sh'), '-i', image];
}
