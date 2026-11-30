import { z } from 'zod';
import type { MirrorConfig } from './types.ts';

const GIB = 1024 ** 3;
const DAY_MS = 24 * 60 * 60 * 1000;

interface ServiceConfig extends MirrorConfig {
  readonly socketPath: string;
  readonly metricsFile: string;
  readonly pathValue: string;
}

const environmentSchema = z.object({
  GIT_MIRROR_SOCKET: z.string().startsWith('/'),
  GIT_MIRROR_DIRECTORY: z.string().startsWith('/'),
  GIT_MIRROR_STATE_DIRECTORY: z.string().startsWith('/'),
  GIT_MIRROR_ADDRESS: z.ipv4(),
  GIT_MIRROR_PORT: z.coerce.number().int().min(1).max(65_535),
  GIT_MIRROR_GIT: z.string().default('git'),
  GIT_MIRROR_GITHUB_API: z.url().default('https://api.github.com'),
  PATH: z.string(),
});

export function loadGitMirrorConfig(
  environment: Readonly<Record<string, string | undefined>>,
): ServiceConfig {
  const parsed = environmentSchema.parse(environment);

  return {
    socketPath: parsed.GIT_MIRROR_SOCKET,
    directory: parsed.GIT_MIRROR_DIRECTORY,
    stateDirectory: parsed.GIT_MIRROR_STATE_DIRECTORY,
    metricsFile: `${parsed.GIT_MIRROR_STATE_DIRECTORY}/git_mirror.prom`,
    pathValue: parsed.PATH,
    address: parsed.GIT_MIRROR_ADDRESS,
    port: parsed.GIT_MIRROR_PORT,
    gitBinary: parsed.GIT_MIRROR_GIT,
    githubAPIURL: parsed.GIT_MIRROR_GITHUB_API,
    limits: {
      answerLimitMs: 8000,
      cloneLimitMs: 10 * 60 * 1000,
      fetchLimitMs: 5 * 60 * 1000,
      mirrorLimitBytes: 2 * GIB,
      totalLimitBytes: 10 * GIB,
      skipDurationMs: 7 * DAY_MS,
      unusedLimitMs: 30 * DAY_MS,
      holdMs: 60 * 60 * 1000,
    },
  };
}
