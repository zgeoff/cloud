import { join } from 'node:path';
import { expireHolds } from './expire-holds.ts';
import { listMirrors } from './list-mirrors.ts';
import { pickFailureKind } from './pick-failure-kind.ts';
import { refreshMirrorSize } from './refresh-mirror-size.ts';
import { removeMirror } from './remove-mirror.ts';
import { runRepoIDCheck } from './run-repo-id-check.ts';
import type { MirrorContext, RepoName } from './types.ts';
import { writePublicCheck } from './write-public-check.ts';

// One pass over the mirrors, a few at a time, each under its lock: removes one that no request has
// used for 30 days, checks that its repo is still public and its GitHub repo ID once a day, and
// ends the holds that have run out. A mirror whose earlier upkeep is still under way is skipped.
export async function runUpkeep(context: MirrorContext): Promise<void> {
  try {
    await runUpkeepPass(context);
  } catch (error) {
    context.log(`git-mirror: the upkeep pass failed: ${formatCause(error)}`);
  }
}

const UPKEEP_CONCURRENCY = 4;

async function runUpkeepPass(context: MirrorContext): Promise<void> {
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
  } catch (error) {
    context.log(`git-mirror: the upkeep failed: ${repo.path}: ${formatCause(error)}`);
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

  const standing = await runRepoIDCheck(context, repo);

  if (standing.kind === 'removed') {
    return;
  }

  const listed = await context.runGit(['-C', mirrorPath, 'ls-remote', 'origin', 'HEAD'], {
    network: true,
    timeoutMs: context.config.limits.fetchLimitMs,
  });

  if (listed.exitCode === 0) {
    // an overdue repo ID check leaves the time as it is, so the mirror stops being served
    if (standing.kind === 'current') {
      await writePublicCheck(mirrorPath, {
        nowMs: context.now(),
        repoIDDueAtMs: standing.dueAtMs,
      });
    }
  } else if (!listed.timedOut && pickFailureKind(listed.stderr) === 'gone') {
    await removeMirror(context, repo, 'the repo is missing, demands auth or redirects');

    return;
  }

  await expireHolds(context, mirrorPath);
  await refreshMirrorSize(context, repo);
}

function formatCause(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
