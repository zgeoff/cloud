import { readRepoID } from './read-repo-id.ts';
import { removeMirror } from './remove-mirror.ts';
import type { MirrorContext, RepoName } from './types.ts';

const REPO_ID_INTERVAL_MS = 24 * 60 * 60 * 1000;

// current: the GitHub repo ID was checked within a day, by this call or an earlier one
// removed: the check removed the mirror
// unverified: the check is overdue and GitHub did not answer
export type RepoIDStanding = 'current' | 'removed' | 'unverified';

// Checks the GitHub repo ID once a day. The caller holds the mirror's lock.
export async function runRepoIDCheck(
  context: MirrorContext,
  repo: RepoName,
): Promise<RepoIDStanding> {
  const recorded = context.state.findRepoID(repo.path);

  if (recorded !== undefined && context.now() - recorded.checkedAtMs < REPO_ID_INTERVAL_MS) {
    return 'current';
  }

  const identity = await readRepoID(context.config.githubAPIURL, repo);

  if (identity.kind === 'unavailable') {
    return 'unverified';
  }

  if (identity.kind === 'missing') {
    await removeMirror(context, repo, 'GitHub serves no public repo at the path');

    return 'removed';
  }

  if (recorded === undefined || recorded.id !== identity.id) {
    await removeMirror(context, repo, 'the repo ID is not the one the mirror was made from');

    return 'removed';
  }

  await context.state.writeRepoID(repo.path, identity.id, context.now());

  return 'current';
}
