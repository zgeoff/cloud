import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// The files that the home server's system reads: the .nix files that nixos/flake.nix lists for it,
// every file they import in turn, and each path that any of them names by a relative path. The
// comments are cut first, because a comment can name a path that nothing reads.
export function readHomeNixReads(root: string): string[] {
  const flake = readFileSync(join(root, 'nixos/flake.nix'), 'utf8');
  const start = flake.indexOf('nixosConfigurations.geoffcloud-home =');
  const block = flake.slice(start, flake.indexOf('};', start));

  const pending = [...block.matchAll(/\.\/(?<path>hosts\/[\w./-]+\.nix)/gu)].map(
    (found) => `nixos/${found.groups?.['path'] ?? ''}`,
  );

  const read = new Set<string>();

  while (pending.length > 0) {
    const path = pending.pop() ?? '';

    if (!read.has(path) && path.endsWith('.nix')) {
      const text = readFileSync(join(root, path), 'utf8').replaceAll(/#.*$/gmu, '');

      for (const found of text.matchAll(/\.\.?\/[\w./-]*[\w-]/gu)) {
        pending.push(join(dirname(path), found[0]));
      }
    }

    read.add(path);
  }

  return [...read].toSorted();
}
