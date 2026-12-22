import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir, writeTreeFiles } from '@zgeoff/testing/fs';
import { readGitEnv, runGit } from '@zgeoff/testing/git';
import { createStubRacingGit } from './create-stub-racing-git.ts';
import { runBashScript } from './run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('create-stub-racing-git-');
  const clone = join(temp.path, 'clone');
  const gitEnv = readGitEnv(join(temp.path, 'home'));

  await runGit(temp.path, gitEnv, ['init', '-q', '-b', 'main', clone]);
  await runGit(clone, gitEnv, ['config', 'maintenance.auto', 'false']);
  await writeTreeFiles(clone, { 'nixos/marker': 'committed\n' });
  await runGit(clone, gitEnv, ['add', '-A']);
  await runGit(clone, gitEnv, ['commit', '-q', '-m', 'marker']);
  await runGit(clone, gitEnv, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(temp.path, 'run.sh'),
    args: [],
    cwd: clone,
    commands: ['git'],
    env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    subjects: () => runGit(clone, gitEnv, ['log', '--format=%s']),
  };
}

test('it commits right after it answers rev-parse origin/main', async () => {
  const ctx = await setupTest();

  createStubRacingGit(ctx.stubDirectory, ctx.cwd);

  await writeFile(ctx.script, 'git rev-parse origin/main > answer\ngit diff HEAD~1 --quiet\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: '' });

  const subjects = await ctx.subjects();

  expect(subjects).toBe('moved\nmarker\n');

  expect(readStubCalls(ctx.stubDirectory).map((call) => call.name)).toStrictEqual([
    'git-moved-head',
  ]);
});

test('it lands no commit on any other call', async () => {
  const ctx = await setupTest();

  createStubRacingGit(ctx.stubDirectory, ctx.cwd);

  await writeFile(ctx.script, 'git rev-parse --abbrev-ref HEAD\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'main\n', stderr: '' });

  const subjects = await ctx.subjects();

  expect(subjects).toBe('marker\n');
  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
