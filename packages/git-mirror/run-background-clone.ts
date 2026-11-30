import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { measureDirectorySize } from './measure-directory-size.ts';
import { readRepoID } from './read-repo-id.ts';
import { sumSizes } from './remove-mirror.ts';
import type { MirrorContext, RepoName } from './types.ts';
import { writePublicCheck } from './write-public-check.ts';

export const STAGING_PREFIX = '.staging-';

// Makes a bare repo in a staging directory, fetches, and only then renames it into place, with the
// export marker, the public check and the repo ID already in it. The clone limit covers the whole
// job and ends every git process it started. It never throws: a failed clone leaves no mirror.
export async function runBackgroundClone(context: MirrorContext, repo: RepoName): Promise<void> {
  const staging = join(context.config.directory, `${STAGING_PREFIX}${crypto.randomUUID()}`);
  const signal = AbortSignal.timeout(context.config.limits.cloneLimitMs);
  const expired = Promise.withResolvers<void>();

  signal.addEventListener('abort', () => expired.resolve(), { once: true });

  try {
    await Promise.race([cloneIntoPlace(context, repo, staging, signal), expired.promise]);

    if (signal.aborted) {
      context.log(`git-mirror: the background clone ran past its limit: ${repo.path}`);
    }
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
  signal: AbortSignal,
): Promise<void> {
  const limits = context.config.limits;

  const identity = await readRepoID(context.config.githubAPIURL, repo, signal);

  if (identity.kind !== 'found') {
    context.log(`git-mirror: the background clone found no public repo: ${repo.path}`);

    return;
  }

  await mkdir(context.config.directory, { recursive: true, mode: 0o755 });

  await context.runGit(['init', '--bare', '--template=', staging], { signal });

  await configureMirror(context, repo, { staging, defaultBranch: identity.defaultBranch, signal });

  const fetched = await context.runGit(['-C', staging, 'fetch', '--prune', '--no-tags', 'origin'], {
    network: true,
    signal,
  });

  if (fetched.exitCode !== 0) {
    if (!fetched.timedOut) {
      context.log(`git-mirror: the background clone failed to fetch: ${repo.path}`);
    }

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

    // each step ends the job once the limit has passed, because the clone's slot is gone by then
    const steps: readonly (() => Promise<unknown>)[] = [
      () => writeFile(join(staging, 'git-daemon-export-ok'), '', { mode: 0o644 }),
      () => writePublicCheck(staging, context.now()),
      () => context.state.writeRepoID(repo.path, identity.id, context.now()),
      () => context.state.writeUse(repo.path, context.now()),
      () => mkdir(dirname(mirrorPath), { recursive: true, mode: 0o755 }),
      () => rename(staging, mirrorPath),
    ];

    for (const step of steps) {
      if (signal.aborted) {
        return;
      }

      await step();
    }

    context.sizes.set(repo.path, size);

    await context.metrics.writeDirectoryBytes(sumSizes(context.sizes));
  });
}

const BRANCH_PATTERN = /^[\w./-]{1,200}$/u;

interface MirrorSetup {
  readonly staging: string;
  readonly defaultBranch: string;
  readonly signal: AbortSignal;
}

async function configureMirror(
  context: MirrorContext,
  repo: RepoName,
  setup: MirrorSetup,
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
    await context.runGit(['-C', setup.staging, 'config', ...setting], { signal: setup.signal });
  }

  if (BRANCH_PATTERN.test(setup.defaultBranch)) {
    await context.runGit(
      ['-C', setup.staging, 'symbolic-ref', 'HEAD', `refs/heads/${setup.defaultBranch}`],
      {
        signal: setup.signal,
      },
    );
  }
}
