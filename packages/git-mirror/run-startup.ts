import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { listMirrors } from './list-mirrors.ts';
import { measureDirectorySize } from './measure-directory-size.ts';
import { sumSizes } from './remove-mirror.ts';
import { STAGING_PREFIX } from './run-background-clone.ts';
import type { MirrorContext } from './types.ts';

// Removes the staging directories that an earlier run left, and measures each mirror.
export async function runStartup(context: MirrorContext): Promise<void> {
  const entries = await readdir(context.config.directory).catch(() => []);

  await Promise.all(
    entries
      .filter((name) => name.startsWith(STAGING_PREFIX))
      .map((name) => rm(join(context.config.directory, name), { recursive: true, force: true })),
  );

  const mirrors = await listMirrors(context.config.directory);

  await Promise.all(
    mirrors.map(async (repo) => {
      const size = await measureDirectorySize(join(context.config.directory, repo.path));

      context.sizes.set(repo.path, size);
    }),
  );

  await context.metrics.writeDirectoryBytes(sumSizes(context.sizes));
}
