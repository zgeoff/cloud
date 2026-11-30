import { expect, test } from 'bun:test';
import { mkdir, readdir } from 'node:fs/promises';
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
