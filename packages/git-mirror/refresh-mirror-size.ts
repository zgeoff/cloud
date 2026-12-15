import { join } from 'node:path';
import { measureDirectorySize } from './measure-directory-size.ts';
import { sumSizes } from './remove-mirror.ts';
import type { MirrorContext, RepoName } from './types.ts';

// Measures the mirror again, so the totals that the clone limit and the metrics read follow what
// is on disk, and returns the mirror's size.
export async function refreshMirrorSize(context: MirrorContext, repo: RepoName): Promise<number> {
  const size = await measureDirectorySize(join(context.config.directory, repo.path));

  context.sizes.set(repo.path, size);

  await context.metrics.writeDirectoryBytes(sumSizes(context.sizes));

  return size;
}
