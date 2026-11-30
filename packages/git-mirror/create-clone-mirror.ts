import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CloneMirrorFetchInput, CloneMirrorFetchOutput } from '@atcx/contract/clone-mirror';
import { parseRepoURL } from './parse-repo-url.ts';
import { pickWantedCommit } from './pick-wanted-commit.ts';
import { sumSizes } from './remove-mirror.ts';
import { runBackgroundClone } from './run-background-clone.ts';
import { runMirrorFetch } from './run-mirror-fetch.ts';
import { toRefMap } from './to-ref-map.ts';
import type { MirrorContext, RepoName } from './types.ts';

export interface CloneMirror {
  readonly answer: (request: CloneMirrorFetchInput) => Promise<CloneMirrorFetchOutput>;

  // resolves when no background clone is running
  readonly waitForBackgroundClone: () => Promise<void>;
}

type Decision =
  | {
      readonly outcome: 'ok';
      readonly source: {
        readonly url: string;
        readonly sha: string;
        readonly branch: string | null;
      };
    }
  | { readonly outcome: string; readonly reason: string };

const TIMED_OUT = Symbol('timed out');

export function createCloneMirror(context: MirrorContext): CloneMirror {
  let activeClone: Promise<void> | null = null;

  const startClone = (repo: RepoName): void => {
    const limits = context.config.limits;

    if (activeClone !== null) {
      context.log(`git-mirror: no background clone, another one is running: ${repo.path}`);
    } else if (context.state.isSkipped(repo.path, context.now())) {
      context.log(`git-mirror: no background clone, the repo is skipped: ${repo.path}`);
    } else if (sumSizes(context.sizes) >= limits.totalLimitBytes) {
      context.log(`git-mirror: no background clone, the mirrors are full: ${repo.path}`);
    } else {
      activeClone = runAndClear(repo);
    }
  };

  const runAndClear = async (repo: RepoName): Promise<void> => {
    try {
      await runBackgroundClone(context, repo);
    } finally {
      activeClone = null;
    }
  };

  const decide = async (request: CloneMirrorFetchInput): Promise<Decision> => {
    const repo = parseRepoURL(request.url);

    if (repo === null) {
      return { outcome: 'invalid_url', reason: 'the URL is not a github.com repo URL' };
    }

    const existing = await stat(join(context.config.directory, repo.path)).catch(() => null);

    if (existing === null) {
      startClone(repo);

      return { outcome: 'no_mirror', reason: 'no mirror yet; cloning in the background' };
    }

    await context.state.writeUse(repo.path, context.now());

    const work = runUnderLock(context, repo, request);

    const decision = await raceDeadline(work, context.config.limits.answerLimitMs);

    return decision === TIMED_OUT
      ? { outcome: 'timeout', reason: 'the fetch took too long' }
      : decision;
  };

  return {
    answer: async (request) => {
      const decision = await decide(request);

      await context.metrics.writeAnswer(decision.outcome);

      if ('source' in decision) {
        return { ok: true, ...decision.source };
      }

      context.log(`git-mirror: answered ok: false, ${decision.reason}: ${request.url}`);

      return { ok: false, reason: decision.reason };
    },
    waitForBackgroundClone: async () => {
      await activeClone;
    },
  };
}

async function runUnderLock(
  context: MirrorContext,
  repo: RepoName,
  request: CloneMirrorFetchInput,
): Promise<Decision> {
  try {
    return await context.lock.run(repo.path, () => answerFromMirror(context, repo, request));
  } catch {
    return { outcome: 'fetch_failed', reason: 'the fetch failed' };
  }
}

async function answerFromMirror(
  context: MirrorContext,
  repo: RepoName,
  request: CloneMirrorFetchInput,
): Promise<Decision> {
  const fetched = await runMirrorFetch(context, repo);

  if (fetched.kind === 'gone') {
    return { outcome: 'repo_gone', reason: 'the repo is missing, demands auth or redirects' };
  }

  if (fetched.kind === 'oversize') {
    return { outcome: 'oversize', reason: 'the mirror passed its size limit' };
  }

  if (fetched.kind === 'failed') {
    return { outcome: 'fetch_failed', reason: 'the fetch failed' };
  }

  const wanted = pickWantedCommit(request, toRefMap(fetched.refs));

  if (!wanted.ok) {
    return { outcome: wanted.code, reason: wanted.reason };
  }

  const holdsCommit = wanted.needsCheck ? await probeCommit(context, repo, wanted.sha) : true;

  if (!holdsCommit) {
    return { outcome: 'missing_commit', reason: 'the mirror lacks the commit' };
  }

  const url = `git://${context.config.address}:${context.config.port}/${repo.path}`;

  return { outcome: 'ok', source: { url, sha: wanted.sha, branch: wanted.branch } };
}

async function probeCommit(context: MirrorContext, repo: RepoName, sha: string): Promise<boolean> {
  const checked = await context.runGit([
    '-C',
    join(context.config.directory, repo.path),
    'cat-file',
    '-e',
    `${sha}^{commit}`,
  ]);

  return checked.exitCode === 0;
}

async function raceDeadline<Result>(
  work: Promise<Result>,
  limitMs: number,
): Promise<Result | typeof TIMED_OUT> {
  const timer = Promise.withResolvers<typeof TIMED_OUT>();

  const handle = setTimeout(() => {
    timer.resolve(TIMED_OUT);
  }, limitMs);

  try {
    return await Promise.race([work, timer.promise]);
  } finally {
    clearTimeout(handle);
  }
}
