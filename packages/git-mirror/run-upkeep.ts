import { join } from 'node:path';
import { expireHolds } from './expire-holds.ts';
import { listMirrors } from './list-mirrors.ts';
import { pickFailureKind } from './pick-failure-kind.ts';
import { readRepoID } from './read-repo-id.ts';
import { refreshMirrorSize } from './refresh-mirror-size.ts';
import { removeMirror } from './remove-mirror.ts';
import type { MirrorContext, RepoName } from './types.ts';
import { writePublicCheck } from './write-public-check.ts';

const UPKEEP_CONCURRENCY = 4;

// One pass over the mirrors, a few at a time, each under its lock: removes one that no request has
// used for 30 days, checks that its repo is still public and its GitHub repo ID once a day, and
// ends the holds that have run out. A mirror whose earlier upkeep is still under way is skipped.
export async function runUpkeep(context: MirrorContext): Promise<void> {
  const mirrors = await listMirrors(context.config.directory);

  const queue = mirrors.filter((repo) => !context.upkeeps.has(repo.path));

  const worker = async (): Promise<void> => {
    for (let repo = queue.shift(); repo !== undefined; repo = queue.shift()) {
      await runLockedUpkeep(context, repo);
    }
  };

  await Promise.all(Array.from({ length: UPKEEP_CONCURRENCY }, worker));
}

async function runLockedUpkeep(context: MirrorContext, repo: RepoName): Promise<void> {
  context.upkeeps.add(repo.path);

  try {
    await context.lock.run(repo.path, () => runMirrorUpkeep(context, repo));
  } catch {
    context.log(`git-mirror: the upkeep failed: ${repo.path}`);
  } finally {
    context.upkeeps.delete(repo.path);
  }
}

async function runMirrorUpkeep(context: MirrorContext, repo: RepoName): Promise<void> {
  const mirrorPath = join(context.config.directory, repo.path);
  const lastUsedMs = context.state.findLastUsedMs(repo.path);

  if (lastUsedMs === undefined) {
    await context.state.writeUse(repo.path, context.now());
  } else if (context.now() - lastUsedMs > context.config.limits.unusedLimitMs) {
    await removeMirror(context, repo, 'no request has used it for 30 days');

    return;
  }

  const listed = await context.runGit(['-C', mirrorPath, 'ls-remote', 'origin', 'HEAD'], {
    network: true,
    timeoutMs: context.config.limits.fetchLimitMs,
  });

  if (listed.exitCode === 0) {
    await writePublicCheck(mirrorPath, context.now());
  } else if (!listed.timedOut && pickFailureKind(listed.stderr) === 'gone') {
    await removeMirror(context, repo, 'the repo is missing, demands auth or redirects');

    return;
  }

  const kept = await checkRepoID(context, repo);

  if (kept) {
    await expireHolds(context, mirrorPath);
    await refreshMirrorSize(context, repo);
  }
}

const REPO_ID_INTERVAL_MS = 24 * 60 * 60 * 1000;

// false when the mirror was removed
async function checkRepoID(context: MirrorContext, repo: RepoName): Promise<boolean> {
  const recorded = context.state.findRepoID(repo.path);

  if (recorded !== undefined && context.now() - recorded.checkedAtMs < REPO_ID_INTERVAL_MS) {
    return true;
  }

  const identity = await readRepoID(context.config.githubAPIURL, repo);

  if (identity.kind === 'unavailable') {
    return true;
  }

  if (identity.kind === 'missing') {
    await removeMirror(context, repo, 'GitHub serves no public repo at the path');

    return false;
  }

  if (recorded === undefined || recorded.id !== identity.id) {
    await removeMirror(context, repo, 'the repo ID is not the one the mirror was made from');

    return false;
  }

  await context.state.writeRepoID(repo.path, identity.id, context.now());

  return true;
}
