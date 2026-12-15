import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { measureDirectorySize } from './measure-directory-size.ts';
import { readRepoID } from './read-repo-id.ts';
import { sumSizes } from './remove-mirror.ts';
import { REPO_ID_INTERVAL_MS } from './run-repo-id-check.ts';
import type { MirrorContext, RepoName } from './types.ts';
import { writePublicCheck } from './write-public-check.ts';

export const STAGING_PREFIX = '.staging-';

export interface CloneJob {
  // aborts at the clone limit
  readonly deadline: AbortSignal;
  readonly renameMirror?: (from: string, to: string) => Promise<void>;
}

interface Publication {
  renaming: Promise<void> | null;
}

// Makes a bare repo in a staging directory, fetches, and only then renames it into place, with the
// export marker, the public check and the repo ID already in it. The clone limit covers the whole
// job and ends every git process it started. It never throws: a failed clone leaves no mirror.
export async function runBackgroundClone(
  context: MirrorContext,
  repo: RepoName,
  job: CloneJob,
): Promise<void> {
  const staging = join(context.config.directory, `${STAGING_PREFIX}${crypto.randomUUID()}`);
  const signal = job.deadline;
  const expired = Promise.withResolvers<void>();
  const renameMirror = job.renameMirror ?? rename;
  const publication: Publication = { renaming: null };

  signal.addEventListener(
    'abort',
    () => {
      expired.resolve();
    },
    { once: true },
  );

  // the deadline check and the start of the rename run in one synchronous step, so either the
  // rename starts before the deadline and the cleanup waits for it, or it never starts
  const startRename = (to: string): Promise<void> | null => {
    if (signal.aborted) {
      return null;
    }

    publication.renaming = renameMirror(staging, to);

    return publication.renaming;
  };

  try {
    await Promise.race([
      cloneIntoPlace(context, repo, { staging, signal, startRename }),
      expired.promise,
    ]);

    if (signal.aborted) {
      context.log(`git-mirror: the background clone ran past its limit: ${repo.path}`);
    }
  } catch {
    context.log(`git-mirror: the background clone failed: ${repo.path}`);
  } finally {
    await Promise.allSettled([publication.renaming]);

    await rm(staging, { recursive: true, force: true });
  }
}

interface CloneTarget {
  readonly staging: string;
  readonly signal: AbortSignal;

  // starts the rename into place, or returns null once the deadline has fired
  readonly startRename: (to: string) => Promise<void> | null;
}

async function cloneIntoPlace(
  context: MirrorContext,
  repo: RepoName,
  target: CloneTarget,
): Promise<void> {
  const staging = target.staging;
  const signal = target.signal;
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

    const checkedAtMs = context.now();

    // each step ends the job once the limit has passed, because the clone's slot is gone by then
    const steps: readonly (() => Promise<unknown>)[] = [
      () => writeFile(join(staging, 'git-daemon-export-ok'), '', { mode: 0o644 }),
      () =>
        writePublicCheck(staging, {
          nowMs: checkedAtMs,
          repoIDDueAtMs: checkedAtMs + REPO_ID_INTERVAL_MS,
        }),
      () => context.state.writeRepoID(repo.path, identity.id, checkedAtMs),
      () => context.state.writeUse(repo.path, context.now()),
      () => mkdir(dirname(mirrorPath), { recursive: true, mode: 0o755 }),
    ];

    for (const step of steps) {
      if (signal.aborted) {
        return;
      }

      await step();
    }

    const renaming = target.startRename(mirrorPath);

    if (renaming === null) {
      return;
    }

    await renaming;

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
