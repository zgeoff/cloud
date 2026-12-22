import { randomBytes } from 'node:crypto';

// Eight hex digits for the containers and volumes of one run. The preload pins faker's seed, so
// faker would give two runs on one Docker daemon the same names.
export function createRunID(): string {
  return randomBytes(4).toString('hex');
}
