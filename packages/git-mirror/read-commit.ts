import { join } from 'node:path';
import type { MirrorContext, RepoName } from './types.ts';

// The commit that a candidate ID names in the mirror, with a tag peeled to its commit: null when
// the mirror lacks the object or the object is a tree or a blob. The candidate is a full object ID
// from a pattern or from the mirror's own refs, so it never reads as an option.
export async function readCommit(
  context: MirrorContext,
  repo: RepoName,
  candidate: string,
): Promise<string | null> {
  const resolved = await context.runGit([
    '-C',
    join(context.config.directory, repo.path),
    'rev-parse',
    '--verify',
    '--quiet',
    `${candidate}^{commit}`,
  ]);

  return resolved.exitCode === 0 ? resolved.stdout.trim() : null;
}
