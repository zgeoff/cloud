import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { readGitEnv, runGit } from '@zgeoff/testing/git';
import { createStubRacingGit } from './create-stub-racing-git.ts';
import { createSwitchCommit } from './create-switch-commit.ts';
import { runBashScript } from './run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('create-stub-racing-git-');
  const clone = join(temp.path, 'clone');
  const gitEnv = readGitEnv(join(temp.path, 'home'));

  await runGit(temp.path, gitEnv, ['init', '-q', '-b', 'main', clone]);
  await runGit(clone, gitEnv, ['config', 'maintenance.auto', 'false']);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(temp.path, 'run.sh'),
    args: [],
    cwd: clone,
    commands: ['git'],
    env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    commit: (files: Readonly<Record<string, string>>) => createSwitchCommit(clone, gitEnv, files),
    trackOriginMain: () =>
      runGit(clone, gitEnv, ['update-ref', 'refs/remotes/origin/main', 'HEAD']),
    subjects: () => runGit(clone, gitEnv, ['log', '--format=%s']),
  };
}

test('it commits right after it answers rev-parse origin/main', async () => {
  const ctx = await setupTest();

  await ctx.commit({ 'nixos/marker': 'committed\n' });
  await ctx.trackOriginMain();

  createStubRacingGit(ctx.stubDirectory, ctx.cwd);

  await writeFile(ctx.script, 'git rev-parse origin/main > answer\ngit diff HEAD~1 --quiet\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: '' });

  const subjects = await ctx.subjects();

  expect(subjects).toBe('moved\nchange the host\n');

  expect(readStubCalls(ctx.stubDirectory).map((call) => call.name)).toStrictEqual([
    'git-moved-head',
  ]);
});

test('it lands no commit on any other call', async () => {
  const ctx = await setupTest();

  await ctx.commit({ 'nixos/marker': 'committed\n' });

  createStubRacingGit(ctx.stubDirectory, ctx.cwd);

  await writeFile(ctx.script, 'git rev-parse --abbrev-ref HEAD\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'main\n', stderr: '' });

  const subjects = await ctx.subjects();

  expect(subjects).toBe('change the host\n');
  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
