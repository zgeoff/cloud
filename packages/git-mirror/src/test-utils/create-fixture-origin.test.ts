import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFixtureOrigin } from './create-fixture-origin.ts';

async function setupTest() {
  const root = await mkdtemp(join(tmpdir(), 'git-mirror-fixture-test-'));
  const origin = await createFixtureOrigin(root, 'example-org/widgets');

  onTestFinished(async () => {
    await origin.remove();

    await rm(root, { recursive: true, force: true });
  });

  // git hands GIT_DIR to a hook that a push from a worktree runs, and GIT_DIR beats -C, so the
  // reads run with PATH alone
  return { origin, gitEnvironment: { PATH: process.env['PATH'] ?? '' } };
}

test('#createFixtureOrigin commits to a branch of the bare repo and returns the commit', async () => {
  const ctx = await setupTest();
  const sha = await ctx.origin.commit('main', 'one.txt');

  const refs =
    await Bun.$`git -C ${ctx.origin.path} for-each-ref --format=${'%(refname) %(objectname)'}`
      .env(ctx.gitEnvironment)
      .text();

  expect(refs).toBe(`refs/heads/main ${sha}\n`);
});

test('#createFixtureOrigin rewinds and removes a branch', async () => {
  const ctx = await setupTest();
  const first = await ctx.origin.commit('main', 'one.txt');

  await ctx.origin.commit('main', 'two.txt');
  await ctx.origin.rewindBranch('main', first);
  await ctx.origin.commit('other', 'three.txt');
  await ctx.origin.removeBranch('other');

  const refs =
    await Bun.$`git -C ${ctx.origin.path} for-each-ref --format=${'%(refname) %(objectname)'}`
      .env(ctx.gitEnvironment)
      .text();

  expect(refs).toBe(`refs/heads/main ${first}\n`);
});

test('#createFixtureOrigin tags a tag, and a tree', async () => {
  const ctx = await setupTest();

  await ctx.origin.commit('main', 'one.txt');
  await ctx.origin.tag('v1');
  await ctx.origin.tagTag('v1-again', 'v1');
  await ctx.origin.tagTree('tree');

  const types =
    await Bun.$`git -C ${ctx.origin.path} for-each-ref --format=${'%(refname) %(objecttype) %(*objecttype)'} refs/tags`
      .env(ctx.gitEnvironment)
      .text();

  expect(types).toBe(
    'refs/tags/tree tree \nrefs/tags/v1 tag commit\nrefs/tags/v1-again tag commit\n',
  );
});
