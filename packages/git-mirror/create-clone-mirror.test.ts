import { expect, onTestFinished, test } from 'bun:test';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { startStubServer } from '@zgeoff/testing/server';
import { createCloneMirror } from './create-clone-mirror.ts';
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

test('#answer keeps the mirror at github.com/<owner>/<repo>.git in lower case, for a URL with or without .git', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: 'https://github.com/Example-Org/Widgets.git', ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const entries = await readdir(join(ctx.directory, 'github.com/example-org'));

  expect(entries).toStrictEqual(['widgets.git']);
});

test('#answer names the same mirror for a URL that differs in case or by the .git suffix', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answers = await Promise.all([
    ctx.mirror.answer({ url: 'https://github.com/Example-Org/Widgets', ref: 'main' }),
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

  const mirrorPath = join(ctx.directory, 'github.com/example-org/widgets.git');

  await waitFor(async () => {
    const tip = await ctx.context.runGit(['-C', mirrorPath, 'rev-parse', 'refs/heads/main']);

    expect(tip.stdout.trim()).toBe(second);
  });

  expect(answer).toStrictEqual({ ok: false, reason: 'the fetch took too long' });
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
      'git-mirror: answered ok: false, no mirror yet; cloning in the background: github.com/example-org/widgets.git',
    ],
  ]);
});

test('#answer ends a background clone at the clone limit even while the repo lookup is slow, and frees the clone slot', async () => {
  const ctx = await setupTest({ cloneLimitMs: 100 });

  const gate = Promise.withResolvers<void>();

  onTestFinished(() => {
    gate.resolve();
  });

  ctx.github.intercept(async (_request, answer) => {
    await gate.promise;

    return answer();
  });

  const startedMs = performance.now();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const elapsedMs = performance.now() - startedMs;

  const mirror = await stat(join(ctx.directory, 'github.com/example-org/widgets.git')).catch(
    () => null,
  );

  expect(mirror).toBeNull();
  expect(elapsedMs).toBeWithin(0, 2000);

  expect(ctx.logs).toContain(
    'git-mirror: the background clone ran past its limit: github.com/example-org/widgets.git',
  );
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

  ctx.github.repos.update('example-org/widgets', { private: true });

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const mirror = await stat(join(ctx.directory, 'github.com/example-org/widgets.git')).catch(
    () => null,
  );

  expect(mirror).toBeNull();
});

test('#answer runs one fetch for requests that arrive while a fetch runs, even when their mirror lookup ends after it, and gives each the result', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const second = await ctx.origin.commit('main', 'two.txt');

  const fetchGate = Promise.withResolvers<void>();
  const lookupGate = Promise.withResolvers<void>();
  const fetchStarts: string[] = [];
  let lookups = 0;

  const gated = createCloneMirror(
    {
      ...ctx.context,
      runGit: async (args, options) => {
        if (args.includes('--atomic')) {
          fetchStarts.push(args.join(' '));

          await fetchGate.promise;
        }

        return ctx.context.runGit(args, options);
      },
    },
    async (path) => {
      lookups += 1;

      if (lookups > 1) {
        await lookupGate.promise;
      }

      return (await stat(path).catch(() => null)) !== null;
    },
  );

  const first = gated.answer({ url: ctx.url, ref: 'main' });
  const later = Array.from({ length: 3 }, () => gated.answer({ url: ctx.url, ref: 'main' }));

  await waitFor(() => {
    expect(fetchStarts).toHaveLength(1);
  });

  fetchGate.resolve();

  const firstAnswer = await first;

  lookupGate.resolve();

  const laterAnswers = await Promise.all(later);

  expect([
    fetchStarts.length,
    [firstAnswer, ...laterAnswers].map((answer) => (answer.ok ? answer.sha : null)),
  ]).toStrictEqual([1, Array.from({ length: 4 }, () => second)]);
});

test('#answer answers within the answer limit when the use record is slow', async () => {
  const ctx = await setupTest({ answerLimitMs: 20 });

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const gate = Promise.withResolvers<void>();

  onTestFinished(() => {
    gate.resolve();
  });

  const slow = createCloneMirror({
    ...ctx.context,
    state: {
      ...ctx.context.state,
      writeUse: async (path, nowMs) => {
        await gate.promise;

        await ctx.context.state.writeUse(path, nowMs);
      },
    },
  });

  const startedMs = performance.now();

  const answer = await slow.answer({ url: ctx.url, ref: 'main' });

  const elapsedMs = performance.now() - startedMs;

  expect(answer).toStrictEqual({ ok: false, reason: 'the fetch took too long' });
  expect(elapsedMs).toBeWithin(0, 200);
});

test('#answer answers within the answer limit when the metrics write is slow', async () => {
  const ctx = await setupTest({ answerLimitMs: 20 });

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const gate = Promise.withResolvers<void>();

  onTestFinished(() => {
    gate.resolve();
  });

  const slow = createCloneMirror({
    ...ctx.context,
    metrics: {
      ...ctx.context.metrics,
      writeAnswer: async (outcome) => {
        await gate.promise;

        await ctx.context.metrics.writeAnswer(outcome);
      },
    },
  });

  const startedMs = performance.now();

  await slow.answer({ url: ctx.url, ref: 'main' });

  expect(performance.now() - startedMs).toBeWithin(0, 200);
});

test('#answer logs the repo path of a refused request, and nothing else of its URL', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({
    url: 'https://user:secret@github.com/example-org/widgets?x=1\nforged line',
    ref: 'main',
  });

  await ctx.mirror.answer({ url: 'https://github.com/example-org/widgets', ref: 'missing' });
  await ctx.mirror.waitForBackgroundClone();

  expect(ctx.logs).toStrictEqual([
    'git-mirror: answered ok: false, the URL is not a github.com repo URL',
    'git-mirror: answered ok: false, no mirror yet; cloning in the background: github.com/example-org/widgets.git',
  ]);
});

test('#answer names the commit of a tag object, whether a ref or a pin gives its ID', async () => {
  const ctx = await setupTest();

  await ctx.origin.tag('v1');
  await ctx.origin.tagTag('v1-again', 'v1');
  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const mirrorPath = join(ctx.directory, 'github.com/example-org/widgets.git');

  const tagObject = await ctx.context.runGit(['-C', mirrorPath, 'rev-parse', 'refs/tags/v1']);

  const answers = await Promise.all([
    ctx.mirror.answer({ url: ctx.url, ref: tagObject.stdout.trim() }),
    ctx.mirror.answer({ url: ctx.url, ref: 'main', sha: tagObject.stdout.trim() }),
    ctx.mirror.answer({ url: ctx.url, ref: 'v1-again' }),
  ]);

  expect(answers).toMatchObject([
    { ok: true, sha: ctx.sha },
    { ok: true, sha: ctx.sha },
    { ok: true, sha: ctx.sha },
  ]);
});

test('#answer says ok: false for a tag that names a tree', async () => {
  const ctx = await setupTest();

  await ctx.origin.tagTree('tree');
  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const answer = await ctx.mirror.answer({ url: ctx.url, ref: 'tree' });

  expect(answer).toStrictEqual({ ok: false, reason: 'the mirror lacks the commit' });
});

test('#answer holds the tip that a failed fetch moved a branch away from', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const second = await ctx.origin.commit('main', 'two.txt');

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.origin.rewindBranch('main', ctx.sha);

  const failing = createCloneMirror({
    ...ctx.context,
    runGit: async (args, options) => {
      const result = await ctx.context.runGit(args, options);

      return args.includes('fetch') ? { ...result, exitCode: 128, stderr: 'fatal: boom' } : result;
    },
  });

  const answer = await failing.answer({ url: ctx.url, ref: 'main' });

  const holds = await ctx.context.runGit([
    '-C',
    join(ctx.directory, 'github.com/example-org/widgets.git'),
    'for-each-ref',
    '--format=%(objectname)',
    'refs/held',
  ]);

  expect([answer, holds.stdout]).toStrictEqual([
    { ok: false, reason: 'the fetch failed' },
    `${second}\n`,
  ]);
});

test('#answer removes a mirror that a fetch grew past the size limit even when the fetch failed', async () => {
  const ctx = await setupTest({ mirrorLimitBytes: 1 });

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const failing = createCloneMirror({
    ...ctx.context,
    runGit: async (args, options) => {
      const result = await ctx.context.runGit(args, options);

      return args.includes('fetch') ? { ...result, exitCode: 128, stderr: 'fatal: boom' } : result;
    },
  });

  const answer = await failing.answer({ url: ctx.url, ref: 'main' });

  const mirror = await stat(join(ctx.directory, 'github.com/example-org/widgets.git')).catch(
    () => null,
  );

  expect([
    answer.ok,
    ctx.context.state.isSkipped('github.com/example-org/widgets.git', ctx.context.now()),
    mirror,
  ]).toStrictEqual([false, true, null]);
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

test('#answer starts no second fetch for a request that arrives during a fetch that ends before its use is written', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const fetchGate = Promise.withResolvers<void>();
  const useGate = Promise.withResolvers<void>();
  let fetches = 0;
  let uses = 0;

  const mirror = createCloneMirror({
    ...ctx.context,
    runGit: async (args, options) => {
      if (args.includes('--atomic')) {
        fetches += 1;

        await fetchGate.promise;
      }

      return ctx.context.runGit(args, options);
    },
    state: {
      ...ctx.context.state,
      writeUse: async (path, nowMs) => {
        uses += 1;

        if (uses > 1) {
          await useGate.promise;
        }

        await ctx.context.state.writeUse(path, nowMs);
      },
    },
  });

  const second = await ctx.origin.commit('main', 'two.txt');

  const first = mirror.answer({ url: ctx.url, ref: 'main' });

  await waitFor(() => {
    expect(fetches).toBe(1);
  });

  const late = mirror.answer({ url: ctx.url, ref: 'main' });

  await waitFor(() => {
    expect(uses).toBe(2);
  });

  fetchGate.resolve();

  const firstAnswer = await first;

  useGate.resolve();

  expect([firstAnswer, await late, fetches]).toMatchObject([
    { ok: true, sha: second },
    { ok: true, sha: second },
    1,
  ]);
});

test('#answer publishes no mirror from a background clone that passes its limit while it writes its state', async () => {
  const ctx = await setupTest({ cloneLimitMs: 200 });

  const release = Promise.withResolvers<void>();
  let reached = false;
  let publication: Promise<unknown> = Promise.resolve();

  const mirror = createCloneMirror({
    ...ctx.context,
    lock: {
      run: (key, task) => {
        const held = ctx.context.lock.run(key, task);

        publication = held;

        return held;
      },
    },
    state: {
      ...ctx.context.state,
      writeRepoID: async (path, id, checkedAtMs) => {
        reached = true;

        await release.promise;

        await ctx.context.state.writeRepoID(path, id, checkedAtMs);
      },
    },
  });

  await mirror.answer({ url: ctx.url, ref: 'main' });
  await mirror.waitForBackgroundClone();

  expect(reached).toBe(true);

  release.resolve();

  await publication;

  const published = await stat(join(ctx.directory, 'github.com/example-org/widgets.git')).catch(
    () => null,
  );

  expect(published).toBeNull();
});

test('#answer leaves the visibility check time alone when the fetch finds the daily repo ID check overdue and GitHub does not answer', async () => {
  const ctx = await setupTest();

  const checkFile = join(ctx.directory, 'github.com/example-org/widgets.git/public-check');

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const before = await readFile(checkFile, 'utf8');

  await ctx.stopGitHub();

  ctx.advanceClock(86_400_000);

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });

  const after = await readFile(checkFile, 'utf8');

  expect(after).toBe(before);
});

test('#answer removes the mirror when the fetch finds the daily repo ID check overdue and the repo ID changed', async () => {
  const ctx = await setupTest();

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  // the fake GitHub can't put another repo at a path it holds
  const other = startStubServer(() => Response.json({ id: 2, default_branch: 'main' }));

  const mirrorOfOther = createCloneMirror({
    ...ctx.context,
    config: { ...ctx.context.config, githubAPIURL: other.url },
  });

  ctx.advanceClock(86_400_000);

  const answer = await mirrorOfOther.answer({ url: ctx.url, ref: 'main' });

  const mirror = await stat(join(ctx.directory, 'github.com/example-org/widgets.git')).catch(
    () => null,
  );

  expect([answer.ok, mirror]).toStrictEqual([false, null]);
  expect(other.requests.map((sent) => sent.path)).toStrictEqual(['/repos/example-org/widgets']);
});

test('#answer leaves the visibility check time alone when the daily repo ID check falls due right after the fetch finds it current', async () => {
  const ctx = await setupTest();

  const checkFile = join(ctx.directory, 'github.com/example-org/widgets.git/public-check');

  await ctx.mirror.answer({ url: ctx.url, ref: 'main' });
  await ctx.mirror.waitForBackgroundClone();

  const before = await readFile(checkFile, 'utf8');

  ctx.advanceClock(86_399_000);

  let idCheckRead = false;

  const mirror = createCloneMirror({
    ...ctx.context,
    now: () => {
      const nowMs = ctx.context.now();

      if (idCheckRead) {
        idCheckRead = false;

        ctx.advanceClock(1000);
      }

      return nowMs;
    },
    state: {
      ...ctx.context.state,
      findRepoID: (path) => {
        idCheckRead = true;

        return ctx.context.state.findRepoID(path);
      },
    },
  });

  await mirror.answer({ url: ctx.url, ref: 'main' });

  const after = await readFile(checkFile, 'utf8');

  expect(after).toBe(before);
});
