import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function measureDirectorySize(path: string): Promise<number> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);

  const sizes = await Promise.all(
    entries.map(async (entry) => {
      const child = join(path, entry.name);

      if (entry.isDirectory()) {
        return measureDirectorySize(child);
      }

      const info = await lstat(child).catch(() => null);

      return info?.size ?? 0;
    }),
  );

  return sizes.reduce((total, size) => total + size, 0);
}
