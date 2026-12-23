import { expect, test } from 'bun:test';
import { chmod, mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { measureDirectorySize } from './measure-directory-size.ts';
import { runUpkeep } from './run-upkeep.ts';
import { createTestMirror } from './src/test-utils/create-test-mirror.ts';

async function setupTest() {
  const testMirror = await createTestMirror();
  const origin = await testMirror.createOrigin('example-org/widgets');
  const sha = await origin.commit('main', 'one.txt');

  const url = 'https://github.com/example-org/widgets';

  await testMirror.mirror.answer({ url, ref: 'main' });
  await testMirror.mirror.waitForBackgroundClone();

  return {
    ...testMirror,
    origin,
    sha,
    url,
    mirrorPath: join(testMirror.directory, 'github.com/example-org/widgets.git'),
  };
}

test('#runUpkeep writes the time of a passing visibility check into the mirror', async () => {
  const ctx = await setupTest();

  ctx.advanceClock(30 * 60 * 1000);

  await runUpkeep(ctx.context);

  const check = await readFile(join(ctx.mirrorPath, 'public-check'), 'utf8');

  expect(check).toBe(`${Math.floor(ctx.context.now() / 1000)}\n`);
});

test('#runUpkeep removes a mirror whose repo is gone', async () => {
  const ctx = await setupTest();

  await ctx.origin.remove();

  await runUpkeep(ctx.context);

  const mirror = await stat(ctx.mirrorPath).catch(() => null);

  expect(mirror).toBeNull();
});

test('#runUpkeep leaves the check time alone when the check fails for another reason', async () => {
  const ctx = await setupTest();
  const before = await readFile(join(ctx.mirrorPath, 'public-check'), 'utf8');

  await ctx.context.runGit([
    '-C',
    ctx.mirrorPath,
    'config',
    'remote.origin.url',
    'https://127.0.0.1:1/example-org/widgets',
  ]);

  ctx.advanceClock(3_600_000);

  await runUpkeep(ctx.context);

  const after = await readFile(join(ctx.mirrorPath, 'public-check'), 'utf8');

  expect(after).toBe(before);
});

test('#runUpkeep removes a mirror whose path a different GitHub repo now holds', async () => {
  const ctx = await setupTest();

  const sentBefore = ctx.github.requests.length;

  ctx.github.repos.update('example-org/widgets', { id: 2 });
  ctx.advanceClock(86_400_000);

  await runUpkeep(ctx.context);

  const mirror = await stat(ctx.mirrorPath).catch(() => null);

  expect(mirror).toBeNull();

  expect(ctx.github.requests.slice(sentBefore).map((sent) => sent.path)).toStrictEqual([
    '/repos/example-org/widgets',
  ]);

  expect(ctx.logs).toContain(
    'git-mirror: removed the mirror, the repo ID is not the one the mirror was made from: github.com/example-org/widgets.git',
  );
});

test('#runUpkeep keeps a mirror whose repo ID is the one it recorded, and checks again a day later', async () => {
  const ctx = await setupTest();

  ctx.advanceClock(86_400_000);

  await runUpkeep(ctx.context);

  expect(ctx.context.state.findRepoID('github.com/example-org/widgets.git')).toStrictEqual({
    id: 1,
    checkedAtMs: ctx.context.now(),
  });
});

test('#runUpkeep does not ask GitHub for the repo ID again within a day', async () => {
  const ctx = await setupTest();

  ctx.advanceClock(3_600_000);

  await runUpkeep(ctx.context);

  const mirror = await stat(ctx.mirrorPath);

  expect(mirror.isDirectory()).toBe(true);

  // the background clone's own lookup, and none after it
  expect(ctx.github.requests.map((sent) => `${sent.method} ${sent.path}`)).toStrictEqual([
    'GET /repos/example-org/widgets',
  ]);
});

test('#runUpkeep removes a mirror when GitHub serves no public repo at its path', async () => {
  const ctx = await setupTest();

  ctx.github.repos.update('example-org/widgets', { private: true });
  ctx.advanceClock(86_400_000);

  await runUpkeep(ctx.context);

  const mirror = await stat(ctx.mirrorPath).catch(() => null);

  expect(mirror).toBeNull();
});

test('#runUpkeep removes a mirror that no request used for 30 days', async () => {
  const ctx = await setupTest();

  ctx.advanceClock(30 * 86_400_000 + 1);

  await runUpkeep(ctx.context);

  const mirror = await stat(ctx.mirrorPath).catch(() => null);

  expect(mirror).toBeNull();
});

test('#runUpkeep keeps a mirror that a request used within 30 days', async () => {
  const ctx = await setupTest();

  ctx.advanceClock(29 * 86_400_000);

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  ctx.advanceClock(2 * 86_400_000);

  await runUpkeep(ctx.context);

  const mirror = await stat(ctx.mirrorPath);

  expect(mirror.isDirectory()).toBe(true);
});

test('#runUpkeep checks the other mirrors while one mirror waits on its lock, and queues no second upkeep for it', async () => {
  const ctx = await setupTest();
  const gadgets = await ctx.createOrigin('example-org/gadgets');

  await gadgets.commit('main', 'a.txt');
  await ctx.mirror.answer({ url: 'https://github.com/example-org/gadgets', ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const release = Promise.withResolvers<void>();
  const held = ctx.context.lock.run('github.com/example-org/widgets.git', () => release.promise);

  ctx.advanceClock(1_800_000);

  const firstPass = runUpkeep(ctx.context);
  const expectedCheck = `${Math.floor(ctx.context.now() / 1000)}\n`;

  await waitFor(async () => {
    const check = await readFile(
      join(ctx.directory, 'github.com/example-org/gadgets.git/public-check'),
      'utf8',
    );

    expect(check).toBe(expectedCheck);
  });

  await runUpkeep(ctx.context);

  release.resolve();

  await Promise.all([held, firstPass]);

  const widgetsCheck = await readFile(join(ctx.mirrorPath, 'public-check'), 'utf8');

  expect(widgetsCheck).toBe(expectedCheck);
});

test('#runUpkeep collects again on the next pass when a collection failed after the last hold ended', async () => {
  const ctx = await setupTest();
  const second = await ctx.origin.commit('main', 'two.txt');

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.origin.rewindBranch('main', ctx.sha);
  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  ctx.advanceClock(3_600_000);

  await runUpkeep({
    ...ctx.context,
    runGit: (args, options) =>
      args.includes('gc')
        ? Promise.resolve({ exitCode: 1, stdout: '', stderr: 'fatal: boom', timedOut: false })
        : ctx.context.runGit(args, options),
  });

  const afterFailure = await ctx.context.runGit(['-C', ctx.mirrorPath, 'cat-file', '-e', second]);

  await runUpkeep(ctx.context);

  const afterRetry = await ctx.context.runGit(['-C', ctx.mirrorPath, 'cat-file', '-e', second]);

  expect([afterFailure.exitCode, afterRetry.exitCode]).toStrictEqual([0, 1]);
});

test('#runUpkeep measures the mirror again, so the cached size follows the disk', async () => {
  const ctx = await setupTest();

  const path = 'github.com/example-org/widgets.git';

  ctx.context.sizes.set(path, 10 ** 9);

  await runUpkeep(ctx.context);

  const onDisk = await measureDirectorySize(ctx.mirrorPath);

  expect(ctx.context.sizes.get(path)).toBe(onDisk);
});

test('#runUpkeep removes a mirror that has no recorded repo ID instead of taking the ID of whatever repo holds the path', async () => {
  const ctx = await setupTest();

  await ctx.context.state.removeMirror('github.com/example-org/widgets.git');

  await runUpkeep(ctx.context);

  const mirror = await stat(ctx.mirrorPath).catch(() => null);

  expect(mirror).toBeNull();
});

test('#runUpkeep keeps an unreachable commit for an hour, and removes it after the hold', async () => {
  const ctx = await setupTest();
  const second = await ctx.origin.commit('main', 'two.txt');

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.origin.rewindBranch('main', ctx.sha);
  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  ctx.advanceClock(3_600_000 - 1);

  await runUpkeep(ctx.context);

  const withinHour = await ctx.context.runGit(['-C', ctx.mirrorPath, 'cat-file', '-e', second]);

  ctx.advanceClock(1);

  await runUpkeep(ctx.context);

  const afterHour = await ctx.context.runGit(['-C', ctx.mirrorPath, 'cat-file', '-e', second]);

  expect([withinHour.exitCode, afterHour.exitCode]).toStrictEqual([0, 1]);
});

test('#runUpkeep leaves the visibility check time alone while the daily repo ID check is overdue and GitHub does not answer', async () => {
  const ctx = await setupTest();
  const before = await readFile(join(ctx.mirrorPath, 'public-check'), 'utf8');

  await ctx.stopGitHub();

  ctx.advanceClock(86_400_000);

  await runUpkeep(ctx.context);

  const after = await readFile(join(ctx.mirrorPath, 'public-check'), 'utf8');

  expect(after).toBe(before);
});

test('#runUpkeep leaves the visibility check time alone when the daily repo ID check falls due while the visibility check runs', async () => {
  const ctx = await setupTest();
  const before = await readFile(join(ctx.mirrorPath, 'public-check'), 'utf8');

  ctx.advanceClock(86_399_000);

  await runUpkeep({
    ...ctx.context,
    runGit: (args, options) => {
      if (args.includes('ls-remote')) {
        ctx.advanceClock(1000);
      }

      return ctx.context.runGit(args, options);
    },
  });

  const after = await readFile(join(ctx.mirrorPath, 'public-check'), 'utf8');

  expect(after).toBe(before);
});

test('#runUpkeep logs why the upkeep of a mirror failed', async () => {
  const ctx = await setupTest();

  await runUpkeep({
    ...ctx.context,
    runGit: () => Promise.reject(new Error('git could not start')),
  });

  expect(ctx.logs).toContain(
    'git-mirror: the upkeep failed: github.com/example-org/widgets.git: git could not start',
  );
});

test('#runUpkeep logs why a whole pass failed, and resolves', async () => {
  const ctx = await setupTest();

  // a device where the mirrors' directory belongs fails the pass's own scan
  const config = { ...ctx.context.config, directory: '/dev/null' };

  await expect(runUpkeep({ ...ctx.context, config })).resolves.toBeUndefined();

  expect(ctx.logs).toContain(
    "git-mirror: the upkeep pass failed: ENOTDIR: not a directory, scandir '/dev/null/github.com'",
  );
});

// root reads a folder whatever its mode, and an agent session in an imp runs as root
test.skipIf(process.getuid?.() === 0)(
  '#runUpkeep logs an owner folder it cannot read, and checks the other mirrors',
  async () => {
    const ctx = await setupTest();

    const locked = join(ctx.directory, 'github.com/locked-org');

    await mkdir(locked);
    await chmod(locked, 0o000);

    ctx.advanceClock(30 * 60 * 1000);

    await runUpkeep(ctx.context);

    const check = await readFile(join(ctx.mirrorPath, 'public-check'), 'utf8');

    expect(check).toBe(`${Math.floor(ctx.context.now() / 1000)}\n`);

    expect(ctx.logs).toContain(
      `git-mirror: skipped the mirrors of locked-org: EACCES: permission denied, scandir '${locked}'`,
    );
  },
);
