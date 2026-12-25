import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { readGitEnv, runGit } from '@zgeoff/testing/git';

// A clone of a bare origin with three commits and deployed/host on the first.
async function setupTest() {
  const temp = createTempDir('move-deployed-host-');
  const origin = join(temp.path, 'origin.git');
  const clone = join(temp.path, 'clone');
  const gitEnv = readGitEnv(join(temp.path, 'home'));
  const summary = join(temp.path, 'summary');

  await writeFile(summary, '');
  await runGit(temp.path, gitEnv, ['init', '-q', '--bare', '-b', 'main', origin]);
  await runGit(temp.path, gitEnv, ['clone', '-q', origin, clone]);
  await runGit(origin, gitEnv, ['config', 'maintenance.auto', 'false']);
  await runGit(clone, gitEnv, ['config', 'maintenance.auto', 'false']);
  await runGit(clone, gitEnv, ['commit', '-q', '--allow-empty', '-m', 'first']);

  const first = await runGit(clone, gitEnv, ['rev-parse', 'HEAD']);

  await runGit(clone, gitEnv, ['commit', '-q', '--allow-empty', '-m', 'second']);

  const second = await runGit(clone, gitEnv, ['rev-parse', 'HEAD']);

  await runGit(clone, gitEnv, ['commit', '-q', '--allow-empty', '-m', 'third']);

  const third = await runGit(clone, gitEnv, ['rev-parse', 'HEAD']);

  await runGit(clone, gitEnv, [
    'push',
    '-q',
    'origin',
    'main',
    `${first.trim()}:refs/tags/deployed/host`,
  ]);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'move-deployed-host.sh'),
    cwd: clone,
    commands: ['base64', 'dirname', 'git', 'tee'],
    env: {
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GH_TOKEN: 'token-value',
      GITHUB_REPOSITORY: 'zgeoff/cloud',
      GITHUB_STEP_SUMMARY: summary,
      REMOTE_URL: origin,
    },
    origin,
    summary,
    first: first.trim(),
    second: second.trim(),
    third: third.trim(),

    // the line that hides the token's http header in the log: x-access-token:token-value in base64
    maskLine: '::add-mask::eC1hY2Nlc3MtdG9rZW46dG9rZW4tdmFsdWU=\n',
    git: async (cwd: string, args: readonly string[]) => {
      const stdout = await runGit(cwd, gitEnv, args);

      return stdout.trim();
    },
  };
}

test('it moves the tag while it holds the value the job read', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: [ctx.third, ctx.first] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.maskLine}deployed/host moved to ${ctx.third}.\n`,
    stderr: '',
  });

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe(`deployed/host moved to ${ctx.third}.\n`);

  const movedTag = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(movedTag).toBe(ctx.third);
});

test('it refuses to move a tag that a newer switch moved meanwhile', async () => {
  const ctx = await setupTest();

  await ctx.git(ctx.cwd, [
    'push',
    '-q',
    '--force',
    'origin',
    `${ctx.second}:refs/tags/deployed/host`,
  ]);

  const result = await runBashScript({ ...ctx, args: [ctx.third, ctx.first] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: `${ctx.maskLine}::error::The host runs ${ctx.third}, but deployed/host did not move from ${ctx.first} (git exited 1): a newer switch may have moved it. Check the host's running commit and the tag, then move the tag by hand: docs/runbooks/host-switches.md.\n`,
    stderr: `To ${ctx.origin}\n ! [rejected]        ${ctx.third} -> deployed/host (stale info)\nerror: failed to push some refs to '${ctx.origin}'\n`,
  });

  const movedTag = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(movedTag).toBe(ctx.second);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it moves the tag from the value a newer switch moved it to when the job read that value', async () => {
  const ctx = await setupTest();

  await ctx.git(ctx.cwd, [
    'push',
    '-q',
    '--force',
    'origin',
    `${ctx.second}:refs/tags/deployed/host`,
  ]);

  const result = await runBashScript({ ...ctx, args: [ctx.third, ctx.second] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.maskLine}deployed/host moved to ${ctx.third}.\n`,
    stderr: '',
  });

  const movedTag = await ctx.git(ctx.origin, ['rev-parse', 'refs/tags/deployed/host']);

  expect(movedTag).toBe(ctx.third);
});

test("it fails with git's status when the remote is unreachable", async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    args: [ctx.third, ctx.first],
    env: { ...ctx.env, REMOTE_URL: join(ctx.tempDirectory, 'missing.git') },
  });

  expect(result).toStrictEqual({
    exitCode: 128,
    stdout: `${ctx.maskLine}::error::The host runs ${ctx.third}, but deployed/host did not move from ${ctx.first} (git exited 128): a newer switch may have moved it. Check the host's running commit and the tag, then move the tag by hand: docs/runbooks/host-switches.md.\n`,
    stderr: expect.toInclude('missing.git'),
  });

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it fails with a usage error when it gets one argument', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: [ctx.third] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: move-deployed-host.sh <revision> <held tag value>\n',
  });
});

test('it moves deployed/home for the home server and leaves deployed/host', async () => {
  const ctx = await setupTest();

  await ctx.git(ctx.cwd, ['push', '-q', 'origin', `${ctx.first}:refs/tags/deployed/home`]);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.third, ctx.first],
    env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.maskLine}deployed/home moved to ${ctx.third}.\n`,
    stderr: '',
  });

  const tags = await ctx.git(ctx.origin, [
    'rev-parse',
    'refs/tags/deployed/home',
    'refs/tags/deployed/host',
  ]);

  expect(tags).toBe(`${ctx.third}\n${ctx.first}`);
});
