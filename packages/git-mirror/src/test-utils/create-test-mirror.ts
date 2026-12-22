import { onTestFinished } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloneMirror } from '../../create-clone-mirror.ts';
import type { CloneMirror } from '../../create-clone-mirror.ts';
import { createKeyedLock } from '../../create-keyed-lock.ts';
import { createMetrics } from '../../create-metrics.ts';
import { createMirrorState } from '../../create-mirror-state.ts';
import { makeGitRunner } from '../../make-git-runner.ts';
import type { Limits, MirrorContext } from '../../types.ts';
import { createFixtureOrigin } from './create-fixture-origin.ts';
import type { FixtureOrigin } from './create-fixture-origin.ts';
import { startStubGitHubAPI } from './start-stub-github-api.ts';
import type { StubGitHubAPI } from './start-stub-github-api.ts';

export interface TestMirror {
  readonly context: MirrorContext;
  readonly mirror: CloneMirror;
  readonly api: StubGitHubAPI;
  readonly directory: string;
  readonly stateDirectory: string;
  readonly logs: string[];
  readonly advanceClock: (durationMs: number) => void;

  // a fixture origin, which the stub GitHub API also serves with the repo ID 1
  readonly createOrigin: (fullName: string) => Promise<FixtureOrigin>;
}

const DEFAULT_LIMITS: Limits = {
  answerLimitMs: 8000,
  cloneLimitMs: 60_000,
  fetchLimitMs: 60_000,
  mirrorLimitBytes: 2 * 1024 ** 3,
  totalLimitBytes: 10 * 1024 ** 3,
  skipDurationMs: 7 * 24 * 60 * 60 * 1000,
  unusedLimitMs: 30 * 24 * 60 * 60 * 1000,
  holdMs: 60 * 60 * 1000,
};

export async function createTestMirror(limits: Partial<Limits> = {}): Promise<TestMirror> {
  const root = await mkdtemp(join(tmpdir(), 'git-mirror-test-'));

  const fixtures = join(root, 'fixtures');
  const directory = join(root, 'mirrors');
  const stateDirectory = join(root, 'state');
  const homeDirectory = join(root, 'home');
  const api = startStubGitHubAPI();
  const origins: FixtureOrigin[] = [];

  onTestFinished(async () => {
    await api.stop();
    await Promise.all(origins.map((origin) => origin.remove()));

    // a test may lock a folder, which has to open again before the root can go
    await Bun.$`chmod -R u+rwx ${root}`;
    await rm(root, { recursive: true, force: true });
  });

  await Promise.all(
    [fixtures, directory, stateDirectory, homeDirectory].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );

  let nowMs = 1_800_000_000_000;
  const logs: string[] = [];

  const context: MirrorContext = {
    config: {
      directory,
      stateDirectory,
      gitBinary: 'git',
      githubAPIURL: api.url,
      address: '169.254.77.1',
      port: 9418,
      limits: { ...DEFAULT_LIMITS, ...limits },
      remoteRewrite: { from: 'https://github.com/', to: `${fixtures}/` },
    },
    runGit: makeGitRunner({
      gitBinary: 'git',
      pathValue: process.env['PATH'] ?? '',
      homeDirectory,
      remoteRewrite: { from: 'https://github.com/', to: `${fixtures}/` },
    }),
    lock: createKeyedLock(),
    state: await createMirrorState(stateDirectory),
    metrics: createMetrics(join(stateDirectory, 'git_mirror.prom')),
    sizes: new Map<string, number>(),
    upkeeps: new Set<string>(),
    now: () => nowMs,
    log: (line) => {
      logs.push(line);
    },
  };

  return {
    context,
    mirror: createCloneMirror(context),
    api,
    directory,
    stateDirectory,
    logs,
    advanceClock: (durationMs) => {
      nowMs += durationMs;
    },
    createOrigin: async (fullName) => {
      const origin = await createFixtureOrigin(fixtures, fullName);

      origins.push(origin);
      api.setRepo(fullName, { id: 1, defaultBranch: 'main' });

      return origin;
    },
  };
}
