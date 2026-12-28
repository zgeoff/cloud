import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createGitCommit, readGitEnv, runGit } from '@zgeoff/testing/git';

// A repository whose first commit carries the deployed/host tag, and the empty output and summary
// files that the runner creates before a step runs.
async function setupTest() {
  const temp = createTempDir('decide-host-switch-');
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
  await runGit(repo, gitEnv, ['tag', 'deployed/host']);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'decide-host-switch.sh'),
    args: [],
    cwd: repo,
    commands: ['bash', 'dirname', 'git', 'tee'],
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

test('it decides a switch of the commit when it changes a host input', async () => {
  const ctx = await setupTest();
  const recorded = await ctx.git(['rev-parse', 'HEAD']);

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/modules/model-gateway.nix': 'content\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`switch=true\nrevision=${head}\nrecorded=${recorded}\ntag=${recorded}\n`);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it decides a switch of a change to a file the drift check copies', async () => {
  const ctx = await setupTest();
  const recorded = await ctx.git(['rev-parse', 'HEAD']);

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'scripts/hold-prod-lock.ts': 'content\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`switch=true\nrevision=${head}\nrecorded=${recorded}\ntag=${recorded}\n`);
});

test("it decides a switch of a change to the stack's encryption salt, which the drift check embeds", async () => {
  const ctx = await setupTest();

  const recorded = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'infra/Pulumi.prod.yaml': 'encryptionsalt: v1:old\nconfig:\n  example:cpu: 2\n',
  });

  await ctx.git(['tag', '-f', 'deployed/host']);

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'infra/Pulumi.prod.yaml': 'encryptionsalt: v1:new\nconfig:\n  example:cpu: 2\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`switch=true\nrevision=${head}\nrecorded=${recorded}\ntag=${recorded}\n`);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it decides no switch of a change to any other line of the stack config', async () => {
  const ctx = await setupTest();

  const recorded = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'infra/Pulumi.prod.yaml': 'encryptionsalt: v1:old\nconfig:\n  example:cpu: 2\n',
  });

  await ctx.git(['tag', '-f', 'deployed/host']);

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'infra/Pulumi.prod.yaml': 'encryptionsalt: v1:old\nconfig:\n  example:cpu: 4\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  const line = `No commit after deployed/host at ${recorded} up to ${head} changes a host input, so nothing switched.\n`;

  expect(result).toStrictEqual({ exitCode: 0, stdout: line, stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(
    `switch=false\nrevision=${head}\nrecorded=${recorded}\ntag=${recorded}\n`,
  );

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe(line);
});

test('it decides a switch of a merge whose resolution alone changes a host file', async () => {
  const ctx = await setupTest();
  const recorded = await ctx.git(['rev-parse', 'HEAD']);

  await ctx.git(['switch', '-qc', 'side']);

  await createGitCommit(ctx.repo, ctx.gitEnv, { 'docs/side.md': 'side\n' });

  await ctx.git(['switch', '-q', 'main']);

  await createGitCommit(ctx.repo, ctx.gitEnv, { 'docs/main.md': 'main\n' });

  await ctx.git(['merge', '-q', '--no-ff', '--no-commit', 'side']);

  // the merge's resolution alone adds the file
  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/modules/model-gateway.nix': '{ }\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`switch=true\nrevision=${head}\nrecorded=${recorded}\ntag=${recorded}\n`);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it decides a switch of a merge whose resolution alone changes the encryption salt', async () => {
  const ctx = await setupTest();

  const recorded = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'infra/Pulumi.prod.yaml': 'encryptionsalt: v1:old\nconfig:\n  example:cpu: 2\n',
  });

  await ctx.git(['tag', '-f', 'deployed/host']);
  await ctx.git(['switch', '-qc', 'side']);

  await createGitCommit(ctx.repo, ctx.gitEnv, { 'docs/side.md': 'side\n' });

  await ctx.git(['switch', '-q', 'main']);

  await createGitCommit(ctx.repo, ctx.gitEnv, { 'docs/main.md': 'main\n' });

  await ctx.git(['merge', '-q', '--no-ff', '--no-commit', 'side']);

  // the merge's resolution alone changes the salt
  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'infra/Pulumi.prod.yaml': 'encryptionsalt: v1:new\nconfig:\n  example:cpu: 2\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`switch=true\nrevision=${head}\nrecorded=${recorded}\ntag=${recorded}\n`);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it decides no switch and says so when no host input changed', async () => {
  const ctx = await setupTest();
  const recorded = await ctx.git(['rev-parse', 'HEAD']);

  await createGitCommit(ctx.repo, ctx.gitEnv, { 'docs/notes.md': 'content\n' });

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/checks/some-check.nix': 'content\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  const line = `No commit after deployed/host at ${recorded} up to ${head} changes a host input, so nothing switched.\n`;

  expect(result).toStrictEqual({ exitCode: 0, stdout: line, stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(
    `switch=false\nrevision=${head}\nrecorded=${recorded}\ntag=${recorded}\n`,
  );

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe(line);
});

test('it decides no switch when deployed host already holds the revision', async () => {
  const ctx = await setupTest();

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/modules/model-gateway.nix': 'content\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  await ctx.git(['tag', '-f', 'deployed/host', head]);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `deployed/host at ${head} already holds every host input of ${head}, so nothing switched.\n`,
    stderr: '',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`switch=false\nrevision=${head}\nrecorded=${head}\ntag=${head}\n`);
});

test('it decides no switch when deployed host is ahead of the revision', async () => {
  const ctx = await setupTest();

  const earlier = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/modules/model-gateway.nix': 'content\n',
  });

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/modules/git-mirror.nix': 'content\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  await ctx.git(['tag', '-f', 'deployed/host', head]);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: earlier } });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `deployed/host at ${head} already holds every host input of ${earlier}, so nothing switched.\n`,
    stderr: '',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`switch=false\nrevision=${earlier}\nrecorded=${head}\ntag=${head}\n`);
});

test('it switches the revision the run tested, not the head of main', async () => {
  const ctx = await setupTest();
  const recorded = await ctx.git(['rev-parse', 'HEAD']);

  const tested = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/modules/model-gateway.nix': 'content\n',
  });

  await createGitCommit(ctx.repo, ctx.gitEnv, { 'docs/notes.md': 'content\n' });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: tested } });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(
    `switch=true\nrevision=${tested}\nrecorded=${recorded}\ntag=${recorded}\n`,
  );
});

test("it records the tag's own value, so an annotated tag is the lease's expected value", async () => {
  const ctx = await setupTest();
  const recorded = await ctx.git(['rev-parse', 'HEAD']);

  await ctx.git(['tag', '-d', 'deployed/host']);
  await ctx.git(['tag', '-a', '-m', 'the host', 'deployed/host']);

  const tag = await ctx.git(['rev-parse', 'refs/tags/deployed/host']);

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/modules/model-gateway.nix': 'content\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`switch=true\nrevision=${head}\nrecorded=${recorded}\ntag=${tag}\n`);
});

test('it fails when the revision is not on main', async () => {
  const ctx = await setupTest();

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/modules/model-gateway.nix': 'content\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'deployed/host']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: `${head} is not on main\n` });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');
});

test('it fails when deployed host is no ancestor of the revision', async () => {
  const ctx = await setupTest();

  await ctx.git(['checkout', '-q', '-b', 'side']);
  await ctx.git(['commit', '-q', '--allow-empty', '-m', 'a commit off the revision']);

  const side = await ctx.git(['rev-parse', 'HEAD']);

  await ctx.git(['tag', '-f', 'deployed/host', side]);
  await ctx.git(['checkout', '-q', 'main']);

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/modules/model-gateway.nix': 'content\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `decide-host-switch: deployed/host at ${side} is not an ancestor of ${head}; set the tag by hand at the live revision\n`,
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');
});

test("it fails with git's status when the tag is missing", async () => {
  const ctx = await setupTest();

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/modules/model-gateway.nix': 'content\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  await ctx.git(['tag', '-d', 'deployed/host']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({
    exitCode: 128,
    stdout: '',
    stderr: 'fatal: Needed a single revision\n',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');
});

test('it fails with a usage error when the revision is missing', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: '' } });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'decide-host-switch: set REVISION\n',
  });
});

test('it switches nothing for the home server while there is no deployed/home tag', async () => {
  const ctx = await setupTest();

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/hosts/geoffcloud-home/configuration.nix': 'content\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, REVISION: head, SWITCH_TARGET: 'geoffcloud-home' },
  });

  const line =
    "There is no deployed/home tag, so the home server's switch is off: nothing switched. docs/runbooks/home-server.md says how to turn it on.\n";

  expect(result).toStrictEqual({ exitCode: 0, stdout: line, stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`switch=false\nrevision=${head}\n`);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe(line);
});

test('it fails for geoffcloud when there is no deployed/host tag', async () => {
  const ctx = await setupTest();
  const head = await ctx.git(['rev-parse', 'HEAD']);

  await ctx.git(['tag', '-d', 'deployed/host']);
  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  expect(result).toStrictEqual({
    exitCode: 128,
    stdout: '',
    stderr: 'fatal: Needed a single revision\n',
  });
});

test.each([
  ['the exposure registry', 'packages/topology/exposure.json'],
  ["the home server's own config", 'nixos/hosts/geoffcloud-home/configuration.nix'],
  ['its pool script', 'nixos/hosts/geoffcloud-home/create-pools.sh'],
  ['a module only it imports', 'nixos/modules/github-mirror.nix'],
])('it decides a switch of the home server for a change to %s', async (_name, path) => {
  const ctx = await setupTest();

  await ctx.git(['tag', 'deployed/home']);

  const recorded = await ctx.git(['rev-parse', 'HEAD']);
  const head = await createGitCommit(ctx.repo, ctx.gitEnv, { [path]: 'content\n' });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, REVISION: head, SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe(`switch=true\nrevision=${head}\nrecorded=${recorded}\ntag=${recorded}\n`);
});

test.each([
  ["the home server's own config", 'nixos/hosts/geoffcloud-home/configuration.nix'],
  ['its pool script', 'nixos/hosts/geoffcloud-home/create-pools.sh'],
  ['a module only it imports', 'nixos/modules/github-mirror.nix'],
])('it decides no switch of geoffcloud for a change to %s', async (_name, path) => {
  const ctx = await setupTest();
  const recorded = await ctx.git(['rev-parse', 'HEAD']);
  const head = await createGitCommit(ctx.repo, ctx.gitEnv, { [path]: 'content\n' });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({ ...ctx, env: { ...ctx.env, REVISION: head } });

  const line = `No commit after deployed/host at ${recorded} up to ${head} changes a host input, so nothing switched.\n`;

  expect(result).toStrictEqual({ exitCode: 0, stdout: line, stderr: '' });
});

test.each([
  ["geoffcloud's own config", 'nixos/hosts/geoffcloud/configuration.nix'],
  ["geoffcloud's disk layout", 'nixos/hosts/geoffcloud-ovh/disko.nix'],
  ['the drift check', 'scripts/hold-prod-lock.ts'],
  ['a module only geoffcloud imports', 'nixos/modules/git-mirror.nix'],
  ['a package only geoffcloud builds', 'nixos/packages/model-gateway.nix'],
])('it decides no switch of the home server for a change to %s', async (_name, path) => {
  const ctx = await setupTest();

  await ctx.git(['tag', 'deployed/home']);

  const recorded = await ctx.git(['rev-parse', 'HEAD']);
  const head = await createGitCommit(ctx.repo, ctx.gitEnv, { [path]: 'content\n' });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, REVISION: head, SWITCH_TARGET: 'geoffcloud-home' },
  });

  const line = `No commit after deployed/home at ${recorded} up to ${head} changes a host input, so nothing switched.\n`;

  expect(result).toStrictEqual({ exitCode: 0, stdout: line, stderr: '' });
});

test("it switches the home server for a change to geoffcloud's imp-host image pin", async () => {
  const ctx = await setupTest();

  await ctx.git(['tag', 'deployed/home']);

  const head = await createGitCommit(ctx.repo, ctx.gitEnv, {
    'nixos/hosts/geoffcloud/configuration.nix': 'image = "ghcr.io/zgeoff/imp-host:9.1.0";\n',
  });

  await ctx.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, REVISION: head, SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toStartWith(`switch=true\nrevision=${head}\n`);
});
