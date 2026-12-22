import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readGitEnv, readGitHead, runGit } from '@zgeoff/testing/git';
import { createSwitchCommit } from './create-switch-commit.ts';

async function setupTest() {
  const temp = createTempDir('create-switch-commit-');
  const gitEnv = readGitEnv(join(temp.path, 'home'));

  await runGit(temp.path, gitEnv, ['init', '-q', '-b', 'main']);
  await runGit(temp.path, gitEnv, ['config', 'maintenance.auto', 'false']);

  return { path: temp.path, gitEnv };
}

test('it commits the named files alone and returns the commit', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.path, 'untracked'), 'x\n');

  const commit = await createSwitchCommit(ctx.path, ctx.gitEnv, { 'nixos/marker': 'committed\n' });
  const head = await readGitHead(ctx.path, ctx.gitEnv);
  const files = await runGit(ctx.path, ctx.gitEnv, ['ls-tree', '-r', '--name-only', 'HEAD']);

  expect(commit).toBe(head);
  expect(files).toBe('nixos/marker\n');
});
