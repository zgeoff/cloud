import { join } from 'node:path';
import { pickFetchOutcome } from './pick-fetch-outcome.ts';
import { readMirrorRefs } from './read-mirror-refs.ts';
import { refreshMirrorSize } from './refresh-mirror-size.ts';
import { removeMirror } from './remove-mirror.ts';
import { runRepoIDCheck } from './run-repo-id-check.ts';
import type { MirrorContext, MirrorRef, RepoName } from './types.ts';
import { writePublicCheck } from './write-public-check.ts';
import { writeUnreachableHolds } from './write-unreachable-holds.ts';

export type MirrorFetchResult =
  | { readonly kind: 'fetched'; readonly refs: readonly MirrorRef[] }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'oversize' };

// Brings the mirror up to date from GitHub, with a prune, all refs or none. The caller holds the
// mirror's lock. A repo that is gone, or a mirror past its size limit, loses its mirror here, and
// a tip that a fetch moved away from gets a hold even when the fetch failed.
export async function runMirrorFetch(
  context: MirrorContext,
  repo: RepoName,
): Promise<MirrorFetchResult> {
  const mirrorPath = join(context.config.directory, repo.path);

  const before = await readMirrorRefs(context.runGit, mirrorPath);

  const fetched = await context.runGit(
    [
      '-C',
      mirrorPath,
      'fetch',
      '--atomic',
      '--prune',
      '--no-tags',
      '--no-write-fetch-head',
      'origin',
    ],
    { network: true, timeoutMs: context.config.limits.fetchLimitMs },
  );

  const after = await readMirrorRefs(context.runGit, mirrorPath);

  await writeUnreachableHolds(context.runGit, mirrorPath, { before, after }, context.now());

  const sizeBytes = await refreshMirrorSize(context, repo);

  const outcome = pickFetchOutcome({
    fetched,
    sizeBytes,
    mirrorLimitBytes: context.config.limits.mirrorLimitBytes,
  });

  if (outcome === 'oversize') {
    await removeMirror(context, repo, 'the mirror passed its size limit');

    await context.state.writeSkip(repo.path, context.now() + context.config.limits.skipDurationMs);

    return { kind: 'oversize' };
  }

  if (outcome === 'gone') {
    await removeMirror(context, repo, 'the repo is missing, demands auth or redirects');

    return { kind: 'gone' };
  }

  if (outcome === 'failed') {
    return { kind: 'failed' };
  }

  const standing = await runRepoIDCheck(context, repo);

  if (standing.kind === 'removed') {
    return { kind: 'gone' };
  }

  // an overdue repo ID check leaves the time as it is, so the mirror stops being served
  if (standing.kind === 'current') {
    await writePublicCheck(mirrorPath, { nowMs: context.now(), repoIDDueAtMs: standing.dueAtMs });
  }

  return { kind: 'fetched', refs: after };
}
