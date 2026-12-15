import type { KeyedLock } from './create-keyed-lock.ts';
import type { Metrics } from './create-metrics.ts';
import type { MirrorState } from './create-mirror-state.ts';

export interface Limits {
  readonly answerLimitMs: number;
  readonly cloneLimitMs: number;
  readonly fetchLimitMs: number;
  readonly mirrorLimitBytes: number;
  readonly totalLimitBytes: number;
  readonly skipDurationMs: number;
  readonly unusedLimitMs: number;
  readonly holdMs: number;
}

// Tests only: git rewrites the https URL to a local fixture, and then also allows the file
// protocol, which production never allows.
export interface RemoteRewrite {
  readonly from: string;
  readonly to: string;
}

export interface MirrorConfig {
  readonly directory: string;
  readonly stateDirectory: string;
  readonly gitBinary: string;
  readonly githubAPIURL: string;
  readonly address: string;
  readonly port: number;
  readonly limits: Limits;
  readonly remoteRewrite?: RemoteRewrite;
}

export interface RepoName {
  readonly owner: string;
  readonly repo: string;
  readonly path: string;
}

export interface GitResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export type RunGit = (args: readonly string[], options?: GitRunOptions) => Promise<GitResult>;

export interface GitRunOptions {
  readonly cwd?: string;
  readonly network?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface MirrorRef {
  readonly name: string;
  readonly sha: string;

  // the commit an annotated tag points at
  readonly peeled: string | null;
}

export interface MirrorContext {
  readonly config: MirrorConfig;
  readonly runGit: RunGit;
  readonly lock: KeyedLock;
  readonly state: MirrorState;
  readonly metrics: Metrics;
  readonly sizes: Map<string, number>;

  // the mirrors whose upkeep is under way
  readonly upkeeps: Set<string>;
  readonly now: () => number;
  readonly log: (line: string) => void;
}
