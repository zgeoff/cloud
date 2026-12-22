import { expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { createGitCommit, readGitEnv, runGit } from '@zgeoff/testing/git';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

// A repository with one empty commit, and the empty output and summary files that the runner
// creates before a step runs.
async function setupTest() {
  const temp = createTempDir('decide-prod-apply-');
  const repo = join(temp.path, 'repo');
  const gitEnv = readGitEnv(join(temp.path, 'home'));
  const output = join(temp.path, 'output');
  const summary = join(temp.path, 'summary');

  await mkdir(repo);
  await writeFile(output, '');
  await writeFile(summary, '');
  await runGit(repo, gitEnv, ['init', '-q', '-b', 'main']);
  await runGit(repo, gitEnv, ['config', 'maintenance.auto', 'false']);
  await runGit(repo, gitEnv, ['commit', '-q', '--allow-empty', '-m', 'start the history']);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'decide-prod-apply.sh'),
    args: [],
    cwd: repo,
    commands: ['git', 'tee'],
    env: {
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
    },
    repo,
    gitEnv,
    output,
    summary,
    git: async (args: readonly string[]) => {
      const stdout = await runGit(repo, gitEnv, args);

      return stdout.trim();
    },
  };
}

test('it decides an apply of the commit when it changes a pulumi input', async () => {
  const ctx = await setupTest();

  await ctx.git(['tag', 'deployed/prod']);

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, { 'infra/index.ts': 'export {};\n' });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`apply=true\nrevision=${head}\n`);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it decides no apply and says so when no pulumi input changed', async () => {
  const ctx = await setupTest();

  await ctx.git(['tag', 'deployed/prod']);

  const deployed = await ctx.git(['rev-parse', 'HEAD']);
  const head = await createGitCommit(ctx.repo, ctx.gitEnv, { 'docs/notes.md': 'notes\n' });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  const line = `No commit after deployed/prod at ${deployed} up to ${head} changes a Pulumi input, so nothing applied.\n`;

  expect(result).toStrictEqual({ exitCode: 0, stdout: line, stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`apply=false\nrevision=${head}\n`);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe(line);
});

test('it decides an apply of a revert that restores the deployed pulumi inputs', async () => {
  const ctx = await setupTest();

  await createGitCommit(ctx.repo, ctx.gitEnv, { 'infra/Pulumi.prod.yaml': 'example:cpu: 2\n' });

  await ctx.git(['tag', 'deployed/prod']);

  await createGitCommit(ctx.repo, ctx.gitEnv, { 'infra/Pulumi.prod.yaml': 'example:cpu: 4\n' });

  await ctx.git(['revert', '--no-edit', 'HEAD']);

  const revert = await ctx.git(['rev-parse', 'HEAD']);

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: revert } });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`apply=true\nrevision=${revert}\n`);
});

test('it decides an apply of a pin bump that merges after a merge with no pulumi input', async () => {
  const ctx = await setupTest();

  await createGitCommit(ctx.repo, ctx.gitEnv, {
    'infra/Pulumi.prod.yaml': 'example:imageTag: 1.0.0\n',
    'nixos/agent.nix': '{ version = "1.0.0"; }\n',
  });

  await ctx.git(['tag', 'deployed/prod']);

  await createGitCommit(ctx.repo, ctx.gitEnv, { 'nixos/agent.nix': '{ version = "2.0.0"; }\n' });

  const bump = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'infra/Pulumi.prod.yaml': 'example:imageTag: 1.1.0\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: bump } });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`apply=true\nrevision=${bump}\n`);
});

test('it fails rather than skipping the apply when git cannot read the commits since the tag', async () => {
  const ctx = await setupTest();

  await ctx.git(['tag', 'deployed/prod']);

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, { 'infra/index.ts': 'export {};\n' });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  // the head commit's root tree, which only the path-limited history walk reads: the ancestry
  // checks read commits alone
  const tree = await ctx.git(['rev-parse', 'HEAD^{tree}']);

  await rm(join(ctx.repo, '.git', 'objects', tree.slice(0, 2), tree.slice(2)));

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({
    exitCode: 128,
    stdout: '',
    stderr: `fatal: unable to read tree (${tree})\n`,
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it refuses a revision that is not on main', async () => {
  const ctx = await setupTest();

  await ctx.git(['tag', 'deployed/prod']);
  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, { 'infra/index.ts': 'export {};\n' });
  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `${head} is not on main\n`,
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');
});

test('it refuses to decide when deployed prod is no ancestor of the revision', async () => {
  const ctx = await setupTest();

  await ctx.git(['switch', '-q', '-c', 'side']);

  const side = await createGitCommit(ctx.repo, ctx.gitEnv, { 'docs/side.md': 'side\n' });

  await ctx.git(['tag', 'deployed/prod']);
  await ctx.git(['switch', '-q', 'main']);

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, { 'infra/index.ts': 'export {};\n' });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `decide-prod-apply: deployed/prod at ${side} is not an ancestor of ${head}; set the tag by hand at the live revision\n`,
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');
});

test('it requires the revision', async () => {
  const ctx = await setupTest();
  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'decide-prod-apply: set REVISION\n',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');
});
