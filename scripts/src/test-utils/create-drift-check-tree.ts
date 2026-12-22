import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

// Copies the scripts that nixos/modules/drift-check.nix lists into <directory>/scripts beside an
// empty infra/, as the host's store tree holds them, and returns the scripts folder. The directory
// must have no node_modules above it, as the store has none.
export function createDriftCheckTree(directory: string): string {
  const root = join(import.meta.dir, '..', '..', '..');
  const module = readFileSync(join(root, 'nixos', 'modules', 'drift-check.nix'), 'utf8');
  const listed = module.match(/^ +\.\.\/\.\.\/scripts\/[\w-]+\.ts$/gmu) ?? [];
  const scripts = join(directory, 'scripts');

  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(directory, 'infra'), { recursive: true });

  for (const line of listed) {
    const name = basename(line.trim());

    cpSync(join(root, 'scripts', name), join(scripts, name));
  }

  return scripts;
}
