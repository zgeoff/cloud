import { expect, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeGitRunner } from './make-git-runner.ts';
import { createFixtureOrigin } from './src/test-utils/create-fixture-origin.ts';

async function setupTest() {
  const root = await mkdtemp(join(tmpdir(), 'git-mirror-runner-'));

  const homeDirectory = join(root, 'home');

  const origin = await createFixtureOrigin(join(root, 'fixtures'), 'example-org/widgets');

  await mkdir(homeDirectory);

  onTestFinished(async () => {
    await origin.remove();

    await rm(root, { recursive: true, force: true });
  });

  await origin.commit('main', 'one.txt');

  return { origin, homeDirectory, root };
}

test('#makeGitRunner refuses the file protocol in a network call, as production does', async () => {
  const ctx = await setupTest();

  const runGit = makeGitRunner({
    gitBinary: 'git',
    pathValue: process.env['PATH'] ?? '',
    homeDirectory: ctx.homeDirectory,
  });

  const listed = await runGit(['ls-remote', ctx.origin.path], { network: true });

  expect([listed.exitCode, listed.stderr]).toStrictEqual([
    128,
    expect.stringContaining('transport'),
  ]);
});

test('#makeGitRunner reaches a fixture through the test-only rewrite', async () => {
  const ctx = await setupTest();

  const runGit = makeGitRunner({
    gitBinary: 'git',
    pathValue: process.env['PATH'] ?? '',
    homeDirectory: ctx.homeDirectory,
    remoteRewrite: { from: 'https://github.com/', to: `${ctx.root}/fixtures/` },
  });

  const listed = await runGit(['ls-remote', 'https://github.com/example-org/widgets', 'main'], {
    network: true,
  });

  expect(listed.stdout).toMatch(/^[\da-f]{40}\trefs\/heads\/main\n$/u);
});

test('#makeGitRunner runs git with the allowlisted environment and no variable of the caller', async () => {
  const ctx = await setupTest();

  const runGit = makeGitRunner({
    gitBinary: 'env',
    pathValue: '/usr/bin:/bin',
    homeDirectory: ctx.homeDirectory,
  });

  const listed = await runGit([]);

  expect(listed.stdout.split('\n').toSorted()).toStrictEqual(
    [
      '',
      'GIT_CONFIG_GLOBAL=/dev/null',
      'GIT_CONFIG_NOSYSTEM=1',
      'GIT_TERMINAL_PROMPT=0',
      `HOME=${ctx.homeDirectory}`,
      'PATH=/usr/bin:/bin',
    ].toSorted(),
  );
});

test('#makeGitRunner kills a command that passes its time limit', async () => {
  const ctx = await setupTest();

  const runGit = makeGitRunner({
    gitBinary: 'sleep',
    pathValue: '/usr/bin:/bin',
    homeDirectory: ctx.homeDirectory,
  });

  const result = await runGit(['5'], { timeoutMs: 100 });

  expect(result.timedOut).toBe(true);
});

test('#makeGitRunner returns at the time limit when a helper of the command keeps the output pipes open', async () => {
  const ctx = await setupTest();

  const runGit = makeGitRunner({
    gitBinary: 'sh',
    pathValue: '/usr/bin:/bin',
    homeDirectory: ctx.homeDirectory,
  });

  const startedMs = performance.now();

  const result = await runGit(['-c', 'sleep 30 & exec sleep 30'], { timeoutMs: 100 });

  expect(result.timedOut).toBe(true);
  expect(performance.now() - startedMs).toBeWithin(0, 2000);
});

test('#makeGitRunner kills a command when its signal aborts, and starts none under an aborted signal', async () => {
  const ctx = await setupTest();

  const runGit = makeGitRunner({
    gitBinary: 'sleep',
    pathValue: '/usr/bin:/bin',
    homeDirectory: ctx.homeDirectory,
  });

  const running = runGit(['30'], { signal: AbortSignal.timeout(100) });

  const refused = await runGit(['30'], { signal: AbortSignal.abort() });
  const aborted = await running;

  expect([aborted.timedOut, refused.timedOut]).toStrictEqual([true, true]);
});
