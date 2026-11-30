import { expect, test } from 'bun:test';
import { loadGitMirrorConfig } from './load-git-mirror-config.ts';

test('#loadGitMirrorConfig reads the service settings from the environment, with the design limits', () => {
  const config = loadGitMirrorConfig({
    GIT_MIRROR_SOCKET: '/run/git-mirror/rpc.sock',
    GIT_MIRROR_DIRECTORY: '/var/lib/git-mirror',
    GIT_MIRROR_STATE_DIRECTORY: '/var/lib/git-mirror-state',
    GIT_MIRROR_ADDRESS: '169.254.77.1',
    GIT_MIRROR_PORT: '9418',
    PATH: '/nix/store/git/bin',
  });

  expect(config).toStrictEqual({
    socketPath: '/run/git-mirror/rpc.sock',
    directory: '/var/lib/git-mirror',
    stateDirectory: '/var/lib/git-mirror-state',
    metricsFile: '/var/lib/git-mirror-state/git_mirror.prom',
    pathValue: '/nix/store/git/bin',
    address: '169.254.77.1',
    port: 9418,
    gitBinary: 'git',
    githubAPIURL: 'https://api.github.com',
    limits: {
      answerLimitMs: 8000,
      cloneLimitMs: 600_000,
      fetchLimitMs: 300_000,
      mirrorLimitBytes: 2_147_483_648,
      totalLimitBytes: 10_737_418_240,
      skipDurationMs: 604_800_000,
      unusedLimitMs: 2_592_000_000,
      holdMs: 3_600_000,
    },
  });
});

test('#loadGitMirrorConfig refuses an environment without the socket', () => {
  expect(() =>
    loadGitMirrorConfig({
      GIT_MIRROR_DIRECTORY: '/var/lib/git-mirror',
      GIT_MIRROR_STATE_DIRECTORY: '/var/lib/git-mirror-state',
      GIT_MIRROR_ADDRESS: '169.254.77.1',
      GIT_MIRROR_PORT: '9418',
      PATH: '/bin',
    }),
  ).toThrow();
});
