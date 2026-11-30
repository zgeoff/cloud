import { expect, test } from 'bun:test';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { runStartup } from './run-startup.ts';
import { createTestMirror } from './src/test-utils/create-test-mirror.ts';

test('#runStartup removes the staging directories that an earlier run left', async () => {
  const ctx = await createTestMirror();

  await mkdir(join(ctx.directory, '.staging-abc', 'objects'), { recursive: true });
  await runStartup(ctx.context);

  const entries = await readdir(ctx.directory);

  expect(entries).toStrictEqual([]);
});

test('#runStartup measures each mirror under the directory', async () => {
  const ctx = await createTestMirror();
  const origin = await ctx.createOrigin('example-org/widgets');

  await origin.commit('main', 'one.txt');
  await ctx.mirror.answer({ url: 'https://github.com/example-org/widgets', ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  ctx.context.sizes.clear();

  await runStartup(ctx.context);

  expect([...ctx.context.sizes.keys()]).toStrictEqual(['github.com/example-org/widgets.git']);
});

test('#runStartup gives a mirror back the export marker that a stop kept from publishing', async () => {
  const ctx = await createTestMirror();
  const origin = await ctx.createOrigin('example-org/widgets');

  await origin.commit('main', 'one.txt');
  await ctx.mirror.answer({ url: 'https://github.com/example-org/widgets', ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const mirrorPath = join(ctx.directory, 'github.com/example-org/widgets.git');

  await rm(join(mirrorPath, 'git-daemon-export-ok'));
  await runStartup(ctx.context);

  const marker = await stat(join(mirrorPath, 'git-daemon-export-ok'));

  expect(marker.isFile()).toBe(true);
});

test('#runStartup removes a mirror with no recorded repo ID', async () => {
  const ctx = await createTestMirror();
  const origin = await ctx.createOrigin('example-org/widgets');

  await origin.commit('main', 'one.txt');
  await ctx.mirror.answer({ url: 'https://github.com/example-org/widgets', ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const mirrorPath = join(ctx.directory, 'github.com/example-org/widgets.git');

  await ctx.context.state.removeMirror('github.com/example-org/widgets.git');

  await runStartup(ctx.context);

  const mirror = await stat(mirrorPath).catch(() => null);

  expect(mirror).toBeNull();
});
