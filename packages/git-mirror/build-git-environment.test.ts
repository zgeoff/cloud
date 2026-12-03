import { expect, test } from 'bun:test';
import { buildGitEnvironment } from './build-git-environment.ts';

test('#buildGitEnvironment holds the allowlisted variables and no other', () => {
  expect(
    buildGitEnvironment({ pathValue: '/nix/store/git/bin', homeDirectory: '/tmp/empty-home' }),
  ).toStrictEqual({
    PATH: '/nix/store/git/bin',
    HOME: '/tmp/empty-home',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  });
});
