import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// The files that the home server's system reads: the flake and its lock, what its modules name by a
// relative path, through any default.nix, and the config of a host that the flake takes a value from.
// Comments are cut first, because a comment can name a path that nothing reads.
export function readHomeNixReads(root: string): string[] {
  const flake = readFileSync(join(root, 'nixos/flake.nix'), 'utf8');
  const start = flake.indexOf('nixosConfigurations.geoffcloud-home =');
  const block = flake.slice(start, flake.indexOf('};', start));

  const pending = [...block.matchAll(/\.\/(?<path>hosts\/[\w./-]+\.nix)/gu)].map(
    (found) => `nixos/${found.groups?.['path'] ?? ''}`,
  );

  // not walked, because the system takes one value of that host, not its modules
  const borrowed = [...block.matchAll(/self\.nixosConfigurations\.(?<host>[\w-]+)/gu)].map(
    (found) => `nixos/hosts/${found.groups?.['host'] ?? ''}/configuration.nix`,
  );

  const read = new Set<string>(['nixos/flake.nix', 'nixos/flake.lock', ...borrowed]);

  while (pending.length > 0) {
    const path = pending.pop() ?? '';
    const isNew = !read.has(path);

    read.add(path);

    if (isNew && existsSync(join(root, path, 'default.nix'))) {
      pending.push(join(path, 'default.nix'));
    } else if (isNew && path.endsWith('.nix')) {
      const text = readFileSync(join(root, path), 'utf8').replaceAll(/#.*$/gmu, '');

      for (const found of text.matchAll(/\.\.?\/[\w./-]*[\w-]/gu)) {
        pending.push(join(dirname(path), found[0]));
      }
    }
  }

  return [...read].toSorted();
}
