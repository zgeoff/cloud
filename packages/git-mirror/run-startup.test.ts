import { expect, test } from 'bun:test';
import { chmod, mkdir, readdir, rm, stat } from 'node:fs/promises';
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

test('#runStartup starts with no mirrors when the mirrors directory does not exist', async () => {
  const ctx = await createTestMirror();

  await rm(ctx.directory, { recursive: true });
  await runStartup(ctx.context);

  expect(ctx.context.sizes.size).toBe(0);
});

test('#runStartup rejects when it cannot scan the mirrors directory', async () => {
  const ctx = await createTestMirror();

  // a device where the directory belongs fails the read with something other than a missing folder
  const config = { ...ctx.context.config, directory: '/dev/null' };

  await expect(runStartup({ ...ctx.context, config })).rejects.toMatchObject({ code: 'ENOTDIR' });
});

// root reads a folder whatever its mode, and an agent session in an imp runs as root
test.skipIf(process.getuid?.() === 0)(
  '#runStartup rejects when it can enter the mirrors directory but not list it',
  async () => {
    const ctx = await createTestMirror();

    await chmod(ctx.directory, 0o300);

    await expect(runStartup(ctx.context)).rejects.toMatchObject({ code: 'EACCES' });
  },
);

// 0o000 stops the scan of the owner's folder, and 0o444 lists its mirrors but opens none of them
test.skipIf(process.getuid?.() === 0).each([
  {
    kind: 'it cannot scan',
    mode: 0o000,
    line: "skipped the mirrors of locked-org: EACCES: permission denied, scandir '<owner>'",
  },
  {
    kind: 'whose mirrors it cannot open',
    mode: 0o444,
    line: "skipped a mirror: github.com/locked-org/tools.git: EACCES: permission denied, open '<owner>/tools.git/git-daemon-export-ok'",
  },
])('#runStartup logs an owner folder $kind and measures the other mirrors', async (locking) => {
  const ctx = await createTestMirror();

  const locked = join(ctx.directory, 'github.com/locked-org');

  await mkdir(join(ctx.directory, 'github.com/example-org/widgets.git'), { recursive: true });
  await mkdir(join(locked, 'tools.git'), { recursive: true });

  await ctx.context.state.writeRepoID('github.com/example-org/widgets.git', 1, 0);
  await ctx.context.state.writeRepoID('github.com/locked-org/tools.git', 2, 0);

  await chmod(locked, locking.mode);
  await runStartup(ctx.context);

  expect([...ctx.context.sizes.keys()]).toStrictEqual(['github.com/example-org/widgets.git']);
  expect(ctx.logs).toStrictEqual([`git-mirror: ${locking.line.replace('<owner>', locked)}`]);
});
