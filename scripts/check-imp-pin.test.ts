import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { readGitEnv, runGit } from '@zgeoff/testing/git';
import { createSwitchCommit } from './src/test-utils/create-switch-commit.ts';

async function setupTest() {
  const temp = createTempDir('check-imp-pin-');
  const repo = join(temp.path, 'repo');
  const gitEnv = readGitEnv(join(temp.path, 'home'));

  await runGit(temp.path, gitEnv, ['init', '-q', '-b', 'main', repo]);
  await runGit(repo, gitEnv, ['config', 'maintenance.auto', 'false']);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'check-imp-pin.sh'),
    cwd: repo,
    commands: ['dirname', 'git', 'grep', 'jq'],
    env: { GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    commit: (files: Readonly<Record<string, string>>) => createSwitchCommit(repo, gitEnv, files),
  };
}

test.each([
  {
    title: 'the imp input of the flake',
    file: 'nixos/flake.nix',
    text: '    imp.url = "github:zgeoff/impz/1234abcd";\n',
    pin: 'moved',
  },
  {
    title: 'the imp entry of the lock',
    file: 'nixos/flake.lock',
    text: '{"nodes":{"imp":{"locked":{"rev":"1234abcd"}},"other":{"locked":{"rev":"1"}}}}\n',
    pin: 'moved',
  },
  {
    title: 'the imp-host image',
    file: 'nixos/hosts/geoffcloud/configuration.nix',
    text: 'image = "ghcr.io/zgeoff/imp-host:9.1.0";\nbase = "ghcr.io/zgeoff/imp-base:9.0.0";\n',
    pin: 'moved',
  },
  {
    title: 'the imp-base image',
    file: 'nixos/hosts/geoffcloud/configuration.nix',
    text: 'image = "ghcr.io/zgeoff/imp-host:9.0.0";\nbase = "ghcr.io/zgeoff/imp-base:9.1.0";\n',
    pin: 'moved',
  },
  {
    title: 'another entry of the lock',
    file: 'nixos/flake.lock',
    text: '{"nodes":{"imp":{"locked":{"rev":"091d533e"}},"other":{"locked":{"rev":"2"}}}}\n',
    pin: 'same',
  },
])('it prints $pin for a change to $title', async (row) => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock':
      '{"nodes":{"imp":{"locked":{"rev":"091d533e"}},"other":{"locked":{"rev":"1"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix':
      'image = "ghcr.io/zgeoff/imp-host:9.0.0";\nbase = "ghcr.io/zgeoff/imp-base:9.0.0";\n',
  });

  const revision = await ctx.commit({ [row.file]: row.text });
  const result = await runBashScript({ ...ctx, args: [running, revision] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: `${row.pin}\n`, stderr: '' });
});

test('it fails, printing no answer, when a commit has no pins to read', async () => {
  const ctx = await setupTest();
  const running = await ctx.commit({ 'nixos/marker': 'no pins\n' });

  const revision = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock':
      '{"nodes":{"imp":{"locked":{"rev":"091d533e"}},"other":{"locked":{"rev":"1"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix':
      'image = "ghcr.io/zgeoff/imp-host:9.0.0";\nbase = "ghcr.io/zgeoff/imp-base:9.0.0";\n',
  });

  const result = await runBashScript({ ...ctx, args: [running, revision] });

  expect({ exitCode: result.exitCode, stdout: result.stdout }).toStrictEqual({
    exitCode: 1,
    stdout: '',
  });
});

test('it fails, printing no answer, when the lock has no imp entry at either commit', async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp_2":{"locked":{"rev":"091d533e"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:9.0.0";\n',
  });

  const revision = await ctx.commit({
    'nixos/flake.lock': '{"nodes":{"imp_2":{"locked":{"rev":"1234abcd"}}}}\n',
  });

  const result = await runBashScript({ ...ctx, args: [running, revision] });

  expect({ exitCode: result.exitCode, stdout: result.stdout }).toStrictEqual({
    exitCode: 1,
    stdout: '',
  });
});

test('it fails with a usage error when it gets one argument', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['HEAD'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: check-imp-pin.sh <running commit> <revision>\n',
  });
});

test("it prints moved for the home server when geoffcloud's imp-host image moves", async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/flake.lock': '{"nodes":{"imp":{"locked":{"rev":"091d533e"}}}}\n',
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:9.0.0";\n',
  });

  const revision = await ctx.commit({
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:9.1.0";\n',
  });

  const result = await runBashScript({
    ...ctx,
    args: [running, revision],
    env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'moved\n', stderr: '' });
});
