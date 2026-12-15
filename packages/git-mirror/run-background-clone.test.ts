import { expect, test } from 'bun:test';
import { readdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { runBackgroundClone } from './run-background-clone.ts';
import { createTestMirror } from './src/test-utils/create-test-mirror.ts';

async function setupTest() {
  const testMirror = await createTestMirror();
  const origin = await testMirror.createOrigin('example-org/widgets');
  const sha = await origin.commit('main', 'one.txt');

  return {
    ...testMirror,
    sha,
    repo: { owner: 'example-org', repo: 'widgets', path: 'github.com/example-org/widgets.git' },
    mirrorPath: join(testMirror.directory, 'github.com/example-org/widgets.git'),
    readStagingFolders: async () => {
      const names = await readdir(testMirror.directory);

      return names.filter((name) => name.startsWith('.staging-'));
    },
  };
}

test('#runBackgroundClone finishes a rename that began before the deadline, and cleans up only after it, leaving the mirror whole', async () => {
  const ctx = await setupTest();

  const deadline = new AbortController();

  const renameGate = Promise.withResolvers<void>();

  const clone = runBackgroundClone(ctx.context, ctx.repo, {
    deadline: deadline.signal,
    renameMirror: async (from, to) => {
      deadline.abort();

      await renameGate.promise;
      await rename(from, to);
    },
  });

  await waitFor(() => {
    expect(ctx.logs).toContain(
      'git-mirror: the background clone ran past its limit: github.com/example-org/widgets.git',
    );
  });

  renameGate.resolve();

  await clone;

  const marker = await stat(join(ctx.mirrorPath, 'git-daemon-export-ok')).catch(() => null);
  const head = await ctx.context.runGit(['-C', ctx.mirrorPath, 'rev-parse', 'refs/heads/main']);

  expect([marker?.isFile(), head.stdout.trim(), await ctx.readStagingFolders()]).toStrictEqual([
    true,
    ctx.sha,
    [],
  ]);
});

test('#runBackgroundClone starts no rename once the deadline has fired, and leaves no mirror', async () => {
  const ctx = await setupTest();

  const deadline = new AbortController();

  let renames = 0;

  await runBackgroundClone(
    {
      ...ctx.context,
      state: {
        ...ctx.context.state,
        writeUse: async (path, nowMs) => {
          deadline.abort();

          await ctx.context.state.writeUse(path, nowMs);
        },
      },
    },
    ctx.repo,
    {
      deadline: deadline.signal,
      renameMirror: async (from, to) => {
        renames += 1;

        await rename(from, to);
      },
    },
  );

  const mirror = await stat(ctx.mirrorPath).catch(() => null);

  expect([renames, mirror, await ctx.readStagingFolders()]).toStrictEqual([0, null, []]);
});
