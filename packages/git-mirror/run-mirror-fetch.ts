import { join } from 'node:path';
import { measureDirectorySize } from './measure-directory-size.ts';
import { pickFailureKind } from './pick-failure-kind.ts';
import { readMirrorRefs } from './read-mirror-refs.ts';
import { removeMirror, sumSizes } from './remove-mirror.ts';
import type { MirrorContext, MirrorRef, RepoName } from './types.ts';
import { writePublicCheck } from './write-public-check.ts';
import { writeUnreachableHolds } from './write-unreachable-holds.ts';

type MirrorFetchResult =
  | { readonly kind: 'fetched'; readonly refs: readonly MirrorRef[] }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'oversize' };

// Brings the mirror up to date from GitHub, with a prune. The caller holds the mirror's lock. A
// repo that is gone, or a mirror past its size limit, loses its mirror here.
export async function runMirrorFetch(
  context: MirrorContext,
  repo: RepoName,
): Promise<MirrorFetchResult> {
  const mirrorPath = join(context.config.directory, repo.path);

  const before = await readMirrorRefs(context.runGit, mirrorPath);

  const fetched = await context.runGit(
    ['-C', mirrorPath, 'fetch', '--prune', '--no-tags', '--no-write-fetch-head', 'origin'],
    { network: true, timeoutMs: context.config.limits.fetchLimitMs },
  );

  if (fetched.exitCode !== 0) {
    if (!fetched.timedOut && pickFailureKind(fetched.stderr) === 'gone') {
      await removeMirror(context, repo, 'the repo is missing, demands auth or redirects');

      return { kind: 'gone' };
    }

    return { kind: 'failed' };
  }

  const after = await readMirrorRefs(context.runGit, mirrorPath);

  await writeUnreachableHolds(context.runGit, mirrorPath, { before, after }, context.now());

  const size = await measureDirectorySize(mirrorPath);

  context.sizes.set(repo.path, size);

  await context.metrics.writeDirectoryBytes(sumSizes(context.sizes));

  if (size > context.config.limits.mirrorLimitBytes) {
    await removeMirror(context, repo, 'the mirror passed its size limit');

    await context.state.writeSkip(repo.path, context.now() + context.config.limits.skipDurationMs);

    return { kind: 'oversize' };
  }

  await writePublicCheck(mirrorPath, context.now());

  return { kind: 'fetched', refs: after };
}
