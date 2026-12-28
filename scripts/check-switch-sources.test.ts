import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { readGitEnv, runGit } from '@zgeoff/testing/git';
import { createSwitchCommit } from './src/test-utils/create-switch-commit.ts';

async function setupTest() {
  const temp = createTempDir('check-switch-sources-');
  const repo = join(temp.path, 'repo');
  const gitEnv = readGitEnv(join(temp.path, 'home'));

  await runGit(temp.path, gitEnv, ['init', '-q', '-b', 'main', repo]);
  await runGit(repo, gitEnv, ['config', 'maintenance.auto', 'false']);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'check-switch-sources.sh'),
    cwd: repo,
    commands: ['dirname', 'git', 'paste'],
    env: { GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    commit: (files: Readonly<Record<string, string>>) => createSwitchCommit(repo, gitEnv, files),
  };
}

test('it passes with no output a change that moves the imp pin', async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/091d533e";\n',
    'nixos/hosts/geoffcloud-ovh/disko.nix': 'disk = 1;\n',
  });

  const head = await ctx.commit({
    'nixos/flake.nix': '    imp.url = "github:zgeoff/impz/1234abcd";\n',
  });

  const result = await runBashScript({ ...ctx, args: [running, head] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

test('it holds a change to the disk layout and the datasets, naming each file', async () => {
  const ctx = await setupTest();

  const running = await ctx.commit({
    'nixos/hosts/geoffcloud-ovh/disko.nix': 'disk = 1;\n',
    'nixos/modules/imp-dataset-key.nix': 'key = 1;\n',
    'nixos/modules/tank-cloud.nix': 'tank = 1;\n',
  });

  const head = await ctx.commit({
    'nixos/hosts/geoffcloud-ovh/disko.nix': 'disk = 2;\n',
    'nixos/modules/imp-dataset-key.nix': 'key = 2;\n',
    'nixos/modules/tank-cloud.nix': 'tank = 2;\n',
  });

  const result = await runBashScript({ ...ctx, args: [running, head] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr:
      "held: the change touches the disk layout or the ZFS datasets (nixos/hosts/geoffcloud-ovh/disko.nix nixos/modules/imp-dataset-key.nix nixos/modules/tank-cloud.nix); get the owner's approval, then switch by hand\n",
  });
});

test('it holds when git cannot read a commit it compares', async () => {
  const ctx = await setupTest();
  const running = await ctx.commit({ 'nixos/hosts/geoffcloud-ovh/disko.nix': 'disk = 1;\n' });

  const result = await runBashScript({
    ...ctx,
    args: [running, '0000000000000000000000000000000000000000'],
  });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr: [
      'fatal: bad object 0000000000000000000000000000000000000000',
      `held: git could not diff ${running} and 0000000000000000000000000000000000000000, so the switch cannot tell whether the disk layout changes`,
      '',
    ].join('\n'),
  });
});

test('it fails with a usage error when it gets one argument', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['abc'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: check-switch-sources.sh <running commit> <revision>\n',
  });
});

test.each(['nixos/hosts/geoffcloud-home/disko.nix', 'nixos/hosts/geoffcloud-home/create-pools.sh'])(
  "it holds the home server's switch for a change to %s",
  async (path) => {
    const ctx = await setupTest();
    const running = await ctx.commit({ 'nixos/flake.nix': 'one\n' });
    const head = await ctx.commit({ [path]: 'disk = 2;\n' });

    const result = await runBashScript({
      ...ctx,
      args: [running, head],
      env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-home' },
    });

    expect(result).toStrictEqual({
      exitCode: 3,
      stdout: '',
      stderr: `held: the change touches the disk layout or the ZFS datasets (${path}); get the owner's approval, then switch by hand\n`,
    });
  },
);

test("it passes the home server's switch for a change to geoffcloud's disk layout", async () => {
  const ctx = await setupTest();
  const running = await ctx.commit({ 'nixos/flake.nix': 'one\n' });
  const head = await ctx.commit({ 'nixos/hosts/geoffcloud-ovh/disko.nix': 'disk = 2;\n' });

  const result = await runBashScript({
    ...ctx,
    args: [running, head],
    env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});
