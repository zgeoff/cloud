import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CloneMirrorFetchInput, CloneMirrorFetchOutput } from '@atcx/contract/clone-mirror';
import { parseRepoURL } from './parse-repo-url.ts';
import { pickWantedCommit } from './pick-wanted-commit.ts';
import { readCommit } from './read-commit.ts';
import { sumSizes } from './remove-mirror.ts';
import { runBackgroundClone } from './run-background-clone.ts';
import { runMirrorFetch } from './run-mirror-fetch.ts';
import type { MirrorFetchResult } from './run-mirror-fetch.ts';
import { toRefMap } from './to-ref-map.ts';
import type { MirrorContext, RepoName } from './types.ts';

export interface CloneMirror {
  readonly answer: (request: CloneMirrorFetchInput) => Promise<CloneMirrorFetchOutput>;

  // resolves when no background clone is running
  readonly waitForBackgroundClone: () => Promise<void>;
}

interface Decision {
  readonly outcome: string;

  // the mirror's path, when the request named a repo the service mirrors
  readonly path?: string | undefined;
  readonly result:
    | {
        readonly ok: true;
        readonly url: string;
        readonly sha: string;
        readonly branch: string | null;
      }
    | { readonly ok: false; readonly reason: string };
}

// One lookup of a mirror and the fetch that follows it, under the mirror's lock. found settles
// before the fetch ends, so each request can write its use while the fetch runs.
interface Flight {
  readonly found: Promise<boolean>;
  readonly fetched: Promise<MirrorFetchResult>;
}

const TIMED_OUT = Symbol('timed out');

export function createCloneMirror(
  context: MirrorContext,
  probeMirror: (path: string) => Promise<boolean> = probeDirectory,
): CloneMirror {
  let activeClone: Promise<void> | null = null;

  // the lookup and fetch that run for each mirror: a request that finds one waits for it and uses
  // its result, so requests for one mirror share one lookup and one fetch
  const flights = new Map<string, Flight>();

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
      await runBackgroundClone(context, repo, {
        deadline: AbortSignal.timeout(context.config.limits.cloneLimitMs),
      });
    } finally {
      activeClone = null;
    }
  };

  const runFlight = async (
    repo: RepoName,
    found: PromiseWithResolvers<boolean>,
  ): Promise<MirrorFetchResult> => {
    try {
      return await context.lock.run(repo.path, async () => {
        const exists = await probeMirror(join(context.config.directory, repo.path));

        found.resolve(exists);

        return exists ? runMirrorFetch(context, repo) : { kind: 'failed' };
      });
    } catch {
      return { kind: 'failed' };
    } finally {
      found.resolve(false);
      flights.delete(repo.path);
    }
  };

  // joins or starts the mirror's flight before any await, so no request can slip in between a
  // lookup and the fetch that follows it
  const joinFlight = (repo: RepoName): Flight => {
    const running = flights.get(repo.path);

    if (running !== undefined) {
      return running;
    }

    const found = Promise.withResolvers<boolean>();
    const started: Flight = { found: found.promise, fetched: runFlight(repo, found) };

    flights.set(repo.path, started);

    return started;
  };

  const decide = async (request: CloneMirrorFetchInput): Promise<Decision> => {
    const repo = parseRepoURL(request.url);

    if (repo === null) {
      return {
        outcome: 'invalid_url',
        result: { ok: false, reason: 'the URL is not a github.com repo URL' },
      };
    }

    const flight = joinFlight(repo);

    if (!(await flight.found)) {
      startClone(repo);

      return {
        outcome: 'no_mirror',
        path: repo.path,
        result: { ok: false, reason: 'no mirror yet; cloning in the background' },
      };
    }

    await context.state.writeUse(repo.path, context.now());

    const fetched = await flight.fetched;

    return answerFromMirror(context, repo, request, fetched);
  };

  return {
    // The limit covers the whole request: the path lookup, the use record, the fetch and the
    // metrics write all run inside it.
    answer: async (request) => {
      const deadline = startDeadline(context.config.limits.answerLimitMs);

      try {
        const decided = await Promise.race([decide(request), deadline.expired]);

        const decision: Decision =
          decided === TIMED_OUT
            ? {
                outcome: 'timeout',
                path: parseRepoURL(request.url)?.path,
                result: { ok: false, reason: 'the fetch took too long' },
              }
            : decided;

        await Promise.race([context.metrics.writeAnswer(decision.outcome), deadline.expired]);

        if (decision.result.ok) {
          return decision.result;
        }

        const where = decision.path === undefined ? '' : `: ${decision.path}`;

        context.log(`git-mirror: answered ok: false, ${decision.result.reason}${where}`);

        return { ok: false, reason: decision.result.reason };
      } finally {
        deadline.stop();
      }
    },
    waitForBackgroundClone: async () => {
      await activeClone;
    },
  };
}

async function probeDirectory(path: string): Promise<boolean> {
  const found = await stat(path).catch(() => null);

  return found !== null;
}

async function answerFromMirror(
  context: MirrorContext,
  repo: RepoName,
  request: CloneMirrorFetchInput,
  fetched: MirrorFetchResult,
): Promise<Decision> {
  const refused = (outcome: string, reason: string): Decision => ({
    outcome,
    path: repo.path,
    result: { ok: false, reason },
  });

  if (fetched.kind === 'gone') {
    return refused('repo_gone', 'the repo is missing, demands auth or redirects');
  }

  if (fetched.kind === 'oversize') {
    return refused('oversize', 'the mirror passed its size limit');
  }

  if (fetched.kind === 'failed') {
    return refused('fetch_failed', 'the fetch failed');
  }

  const wanted = pickWantedCommit(request, toRefMap(fetched.refs));

  if (!wanted.ok) {
    return refused(wanted.code, wanted.reason);
  }

  const commit = await readCommit(context, repo, wanted.sha);

  if (commit === null) {
    return refused('missing_commit', 'the mirror lacks the commit');
  }

  const url = `git://${context.config.address}:${context.config.port}/${repo.path}`;

  return {
    outcome: 'ok',
    path: repo.path,
    result: { ok: true, url, sha: commit, branch: wanted.branch },
  };
}

interface Deadline {
  readonly expired: Promise<typeof TIMED_OUT>;
  readonly stop: () => void;
}

function startDeadline(limitMs: number): Deadline {
  const timer = Promise.withResolvers<typeof TIMED_OUT>();

  const handle = setTimeout(() => {
    timer.resolve(TIMED_OUT);
  }, limitMs);

  return {
    expired: timer.promise,
    stop: () => {
      clearTimeout(handle);
    },
  };
}
