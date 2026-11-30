import { expect, test } from 'bun:test';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createTestMirror } from './src/test-utils/create-test-mirror.ts';
import type { Limits } from './types.ts';

async function setupTest(limits: Partial<Limits> = {}) {
  const testMirror = await createTestMirror(limits);
  const origin = await testMirror.createOrigin('example-org/widgets');
  const sha = await origin.commit('main', 'one.txt');

  return { ...testMirror, origin, sha, url: 'https://github.com/example-org/widgets' };
}

test('#answer says ok: false for a URL that is not a github.com repo URL', async () => {
  const ctx = await setupTest();

  const answer = await ctx.mirror.answer({
    url: 'https://gitlab.com/example-org/widgets',
    ref: 'main',
  });

  expect(answer).toStrictEqual({ ok: false, reason: 'the URL is not a github.com repo URL' });
});

test('#answer says ok: false and clones in the background for a repo with no mirror', async () => {
  const ctx = await setupTest();
  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  await ctx.mirror.waitForBackgroundClone();

  const exported = await stat(
    join(ctx.directory, 'github.com/example-org/widgets.git/git-daemon-export-ok'),
  );

  expect([answer, exported.isFile()]).toStrictEqual([
    { ok: false, reason: 'no mirror yet; cloning in the background' },
    true,
  ]);
});

test('#answer gives a clone URL on git daemon, the commit and the branch once the mirror exists', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  expect(answer).toStrictEqual({
    ok: true,
    url: 'git://169.254.77.1:9418/github.com/example-org/widgets.git',
    sha: ctx.sha,
    branch: 'main',
  });
});

test('#answer names the same mirror for a URL that differs in case or by the .git suffix', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answers = await Promise.all([
    ctx.mirror.answer({ url: 'https://github.com/Example-Org/Widgets.git', ref: 'main' }),
    ctx.mirror.answer({ url: 'https://GITHUB.com/example-org/WIDGETS', ref: 'main' }),
  ]);

  expect(answers.map((answer) => answer.ok)).toStrictEqual([true, true]);
});

test('#answer fetches a commit that the origin gained since the last request', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const second = await ctx.origin.commit('main', 'two.txt');
  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  expect(answer).toMatchObject({ ok: true, sha: second, branch: 'main' });
});

test('#answer resolves an annotated tag to its commit with a null branch', async () => {
  const ctx = await setupTest();

  await ctx.origin.tag('v1');
  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'v1' });

  expect(answer).toMatchObject({ ok: true, sha: ctx.sha, branch: null });
});

test('#answer lets a ref that is a commit ID stand for itself, with a null branch', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answer = await ctx.mirror.answer({ url: ctx.url, ref: ctx.sha, sha: 'e'.repeat(40) });

  expect(answer).toMatchObject({ ok: true, sha: ctx.sha, branch: null });
});

test('#answer lets a pinned commit win over the ref and keeps the ref branch', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();
  await ctx.origin.commit('main', 'two.txt');

  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'main', sha: ctx.sha });

  expect(answer).toMatchObject({ ok: true, sha: ctx.sha, branch: 'main' });
});

test('#answer says ok: false when the mirror lacks the pinned commit', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'main', sha: 'e'.repeat(40) });

  expect(answer).toStrictEqual({ ok: false, reason: 'the mirror lacks the commit' });
});

test('#answer says ok: false when the mirror lacks the commit that the ref names', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'e'.repeat(40) });

  expect(answer).toStrictEqual({ ok: false, reason: 'the mirror lacks the commit' });
});

test('#answer says ok: false when the ref is missing and no commit is pinned', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'gone' });

  expect(answer).toStrictEqual({
    ok: false,
    reason: 'the mirror has no branch or tag of that name',
  });
});

test('#answer never treats a ref or a pin shaped like an option as anything but a name', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answers = await Promise.all([
    ctx.mirror.answer({ url: ctx.url, ref: '--upload-pack=touch /tmp/pwned' }),
    ctx.mirror.answer({ url: ctx.url, ref: 'main', sha: '--output=/tmp/pwned' }),
  ]);

  expect(answers).toStrictEqual([
    { ok: false, reason: 'the mirror has no branch or tag of that name' },
    { ok: false, reason: 'the pinned commit is not a full commit ID' },
  ]);
});

test('#answer removes the mirror and says ok: false when the origin is gone', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();
  await ctx.origin.remove();

  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  const mirror = await stat(join(ctx.directory, 'github.com/example-org/widgets.git')).catch(
    () => null,
  );

  expect([answer.ok, mirror]).toStrictEqual([false, null]);
});

test('#answer keeps the mirror when the fetch fails for another reason', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();
  await ctx.origin.remove();

  await ctx.context.runGit([
    '-C',
    join(ctx.directory, 'github.com/example-org/widgets.git'),
    'config',
    'remote.origin.url',
    'https://127.0.0.1:1/example-org/widgets',
  ]);

  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  const mirror = await stat(join(ctx.directory, 'github.com/example-org/widgets.git')).catch(
    () => null,
  );

  expect([answer, mirror?.isDirectory()]).toStrictEqual([
    { ok: false, reason: 'the fetch failed' },
    true,
  ]);
});

test('#answer says ok: false when the fetch passes the answer limit, and the fetch runs on', async () => {
  const ctx = await setupTest({ answerLimitMs: 100 });

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const release = Promise.withResolvers<void>();
  const held = ctx.context.lock.run('github.com/example-org/widgets.git', () => release.promise);

  const second = await ctx.origin.commit('main', 'two.txt');
  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  release.resolve();

  await held;

  const later = await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  expect([answer, later]).toMatchObject([
    { ok: false, reason: 'the fetch took too long' },
    { ok: true, sha: second },
  ]);
});

test('#answer runs one fetch per mirror at a time, and each request waits for it', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const second = await ctx.origin.commit('main', 'two.txt');

  const answers = await Promise.all(
    Array.from({ length: 4 }, () => ctx.mirror.answer({ url: ctx.url, ref: 'main' })),
  );

  expect(answers.map((answer) => (answer.ok ? answer.sha : null))).toStrictEqual(
    Array.from({ length: 4 }, () => second),
  );
});

test('#answer writes the public check time, the export marker and a filter setting into the mirror', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const mirrorPath = join(ctx.directory, 'github.com/example-org/widgets.git');

  const check = await readFile(join(mirrorPath, 'public-check'), 'utf8');
  const filter = await ctx.context.runGit(['-C', mirrorPath, 'config', 'uploadpack.allowFilter']);
  const head = await ctx.context.runGit(['-C', mirrorPath, 'symbolic-ref', 'HEAD']);

  expect([check, filter.stdout, head.stdout]).toStrictEqual([
    `${Math.floor(ctx.context.now() / 1000)}\n`,
    'true\n',
    'refs/heads/main\n',
  ]);
});

test('#answer holds the tip of a branch that the origin rewound, for the hold time', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const second = await ctx.origin.commit('main', 'two.txt');

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.origin.rewindBranch('main', ctx.sha);
  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  const mirrorPath = join(ctx.directory, 'github.com/example-org/widgets.git');

  const held = await ctx.context.runGit(['-C', mirrorPath, 'cat-file', '-e', second]);

  const holds = await ctx.context.runGit([
    '-C',
    mirrorPath,
    'for-each-ref',
    '--format=%(objectname)',
    'refs/held',
  ]);

  expect([held.exitCode, holds.stdout]).toStrictEqual([0, `${second}\n`]);
});

test('#answer holds no tip of a branch that only moved forward', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();
  await ctx.origin.commit('main', 'two.txt');
  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  const holds = await ctx.context.runGit([
    '-C',
    join(ctx.directory, 'github.com/example-org/widgets.git'),
    'for-each-ref',
    'refs/held',
  ]);

  expect(holds.stdout).toBe('');
});

test('#answer removes a mirror that a fetch takes past its size limit, and skips the repo', async () => {
  const ctx = await setupTest({ mirrorLimitBytes: 1 });

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  const skipped = ctx.context.state.isSkipped(
    'github.com/example-org/widgets.git',
    ctx.context.now(),
  );

  const mirror = await stat(join(ctx.directory, 'github.com/example-org/widgets.git')).catch(
    () => null,
  );

  expect([answer.ok, skipped, mirror]).toStrictEqual([false, true, null]);
});

test('#answer makes no mirror of a clone past the size limit, and skips the repo for 7 days', async () => {
  const ctx = await setupTest({ mirrorLimitBytes: 1 });

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const path = 'github.com/example-org/widgets.git';

  const mirror = await stat(join(ctx.directory, path)).catch(() => null);

  expect([
    mirror,
    ctx.context.state.isSkipped(path, ctx.context.now() + 6 * 24 * 60 * 60 * 1000),
    ctx.context.state.isSkipped(path, ctx.context.now() + 7 * 24 * 60 * 60 * 1000),
  ]).toStrictEqual([null, true, false]);
});

test('#answer starts no background clone while the mirrors total the limit, and logs the skip', async () => {
  const ctx = await setupTest({ totalLimitBytes: 0 });

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const mirror = await stat(join(ctx.directory, 'github.com/example-org/widgets.git')).catch(
    () => null,
  );

  expect([mirror, ctx.logs]).toStrictEqual([
    null,
    [
      'git-mirror: no background clone, the mirrors are full: github.com/example-org/widgets.git',
      'git-mirror: answered ok: false, no mirror yet; cloning in the background: https://github.com/example-org/widgets',
    ],
  ]);
});

test('#answer runs one background clone at a time', async () => {
  const ctx = await setupTest();

  await ctx.createOrigin('example-org/gadgets');
  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.answer({ url: 'https://github.com/example-org/gadgets', ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  expect(ctx.logs).toContain(
    'git-mirror: no background clone, another one is running: github.com/example-org/gadgets.git',
  );
});

test('#answer makes no mirror of a repo that GitHub does not serve', async () => {
  const ctx = await setupTest();

  ctx.api.removeRepo('example-org/widgets');

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const mirror = await stat(join(ctx.directory, 'github.com/example-org/widgets.git')).catch(
    () => null,
  );

  expect(mirror).toBeNull();
});

test('#answer counts each answer by outcome in the textfile metrics', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();
  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.answer({ url: 'https://example.org/x', ref: 'main' });

  const text = await readFile(join(ctx.stateDirectory, 'git_mirror.prom'), 'utf8');

  const lines = text.split('\n').filter((line) => line.startsWith('git_mirror_answers_total'));

  expect(lines).toStrictEqual([
    'git_mirror_answers_total{outcome="invalid_url"} 1',
    'git_mirror_answers_total{outcome="no_mirror"} 1',
    'git_mirror_answers_total{outcome="ok"} 1',
  ]);
});
