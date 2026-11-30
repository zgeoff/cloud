import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { measureDirectorySize } from './measure-directory-size.ts';
import { readRepoID } from './read-repo-id.ts';
import { sumSizes } from './remove-mirror.ts';
import type { MirrorContext, RepoName } from './types.ts';
import { writePublicCheck } from './write-public-check.ts';

export const STAGING_PREFIX = '.staging-';

// Makes a bare repo in a staging directory, sets its refspecs, fetches, and only when the fetch
// succeeds renames it into place and exports it. It never throws: a failed clone leaves no mirror.
export async function runBackgroundClone(context: MirrorContext, repo: RepoName): Promise<void> {
  const staging = join(context.config.directory, `${STAGING_PREFIX}${crypto.randomUUID()}`);

  try {
    await cloneIntoPlace(context, repo, staging);
  } catch {
    context.log(`git-mirror: the background clone failed: ${repo.path}`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function cloneIntoPlace(
  context: MirrorContext,
  repo: RepoName,
  staging: string,
): Promise<void> {
  const limits = context.config.limits;

  const identity = await readRepoID(context.config.githubAPIURL, repo);

  if (identity.kind !== 'found') {
    context.log(`git-mirror: the background clone found no public repo: ${repo.path}`);

    return;
  }

  await mkdir(context.config.directory, { recursive: true, mode: 0o755 });

  await context.runGit(['init', '--bare', '--template=', staging]);

  await configureMirror(context, repo, staging, identity.defaultBranch);

  const fetched = await context.runGit(['-C', staging, 'fetch', '--prune', '--no-tags', 'origin'], {
    network: true,
    timeoutMs: limits.cloneLimitMs,
  });

  if (fetched.exitCode !== 0) {
    const reason = fetched.timedOut ? 'ran past its limit' : 'failed to fetch';

    context.log(`git-mirror: the background clone ${reason}: ${repo.path}`);

    return;
  }

  const size = await measureDirectorySize(staging);

  if (size > limits.mirrorLimitBytes) {
    await context.state.writeSkip(repo.path, context.now() + limits.skipDurationMs);

    context.log(
      `git-mirror: the clone passed its size limit, so the repo is skipped: ${repo.path}`,
    );

    return;
  }

  await context.lock.run(repo.path, async () => {
    const mirrorPath = join(context.config.directory, repo.path);

    const existing = await stat(mirrorPath).catch(() => null);

    if (existing !== null) {
      return;
    }

    await mkdir(dirname(mirrorPath), { recursive: true, mode: 0o755 });
    await rename(staging, mirrorPath);
    await writeFile(join(mirrorPath, 'git-daemon-export-ok'), '', { mode: 0o644 });
    await writePublicCheck(mirrorPath, context.now());

    await context.state.writeRepoID(repo.path, identity.id, context.now());
    await context.state.writeUse(repo.path, context.now());

    context.sizes.set(repo.path, size);

    await context.metrics.writeDirectoryBytes(sumSizes(context.sizes));
  });
}

const BRANCH_PATTERN = /^[\w./-]{1,200}$/u;

async function configureMirror(
  context: MirrorContext,
  repo: RepoName,
  staging: string,
  defaultBranch: string,
): Promise<void> {
  const settings: readonly (readonly string[])[] = [
    ['remote.origin.url', `https://github.com/${repo.owner}/${repo.repo}`],
    ['--add', 'remote.origin.fetch', '+refs/heads/*:refs/heads/*'],
    ['--add', 'remote.origin.fetch', '+refs/tags/*:refs/tags/*'],
    ['uploadpack.allowFilter', 'true'],
    ['uploadpack.hideRefs', 'refs/held'],
    ['core.logAllRefUpdates', 'false'],
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
  ];

  for (const setting of settings) {
    await context.runGit(['-C', staging, 'config', ...setting]);
  }

  if (BRANCH_PATTERN.test(defaultBranch)) {
    await context.runGit(['-C', staging, 'symbolic-ref', 'HEAD', `refs/heads/${defaultBranch}`]);
  }
}
