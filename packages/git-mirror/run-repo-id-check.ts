import { readRepoID } from './read-repo-id.ts';
import { removeMirror } from './remove-mirror.ts';
import type { MirrorContext, RepoName } from './types.ts';

export const REPO_ID_INTERVAL_MS = 24 * 60 * 60 * 1000;

// current: the GitHub repo ID was checked within a day, and the next check falls due at dueAtMs
// removed: the check removed the mirror
// unverified: the check is overdue and GitHub did not answer
export type RepoIDStanding =
  | { readonly kind: 'current'; readonly dueAtMs: number }
  | { readonly kind: 'removed' }
  | { readonly kind: 'unverified' };

// Checks the GitHub repo ID once a day. The caller holds the mirror's lock.
export async function runRepoIDCheck(
  context: MirrorContext,
  repo: RepoName,
): Promise<RepoIDStanding> {
  const recorded = context.state.findRepoID(repo.path);

  if (recorded !== undefined && context.now() - recorded.checkedAtMs < REPO_ID_INTERVAL_MS) {
    return { kind: 'current', dueAtMs: recorded.checkedAtMs + REPO_ID_INTERVAL_MS };
  }

  const identity = await readRepoID(context.config.githubAPIURL, repo);

  if (identity.kind === 'unavailable') {
    return { kind: 'unverified' };
  }

  if (identity.kind === 'missing') {
    await removeMirror(context, repo, 'GitHub serves no public repo at the path');

    return { kind: 'removed' };
  }

  if (recorded === undefined || recorded.id !== identity.id) {
    await removeMirror(context, repo, 'the repo ID is not the one the mirror was made from');

    return { kind: 'removed' };
  }

  const checkedAtMs = context.now();

  await context.state.writeRepoID(repo.path, identity.id, checkedAtMs);

  return { kind: 'current', dueAtMs: checkedAtMs + REPO_ID_INTERVAL_MS };
}
