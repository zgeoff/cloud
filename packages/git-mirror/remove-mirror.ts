import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { MirrorContext, RepoName } from './types.ts';

// The caller holds the mirror's lock.
export async function removeMirror(
  context: MirrorContext,
  repo: RepoName,
  reason: string,
): Promise<void> {
  await rm(join(context.config.directory, repo.path), { recursive: true, force: true });

  context.sizes.delete(repo.path);

  await context.state.removeMirror(repo.path);
  await context.metrics.writeDirectoryBytes(sumSizes(context.sizes));

  context.log(`git-mirror: removed the mirror, ${reason}: ${repo.path}`);
}

export function sumSizes(sizes: ReadonlyMap<string, number>): number {
  return [...sizes.values()].reduce((total, size) => total + size, 0);
}
