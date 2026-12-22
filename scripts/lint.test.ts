import { expect, test } from 'bun:test';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { readGitEnv, runGit } from '@zgeoff/testing/git';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

// Each tool exits 1 on findings, checked on 2026-10-14 through `docker run` with nixpkgs' nixfmt
// 1.5.0, deadnix 1.3.2 and ruff 0.15.14. The script lints a copy of itself, never the real repo.
async function setupTest() {
  const temp = createTempDir('lint-');
  const repo = join(temp.path, 'repo');
  const gitEnv = readGitEnv(join(temp.path, 'home'));

  await mkdir(join(repo, 'scripts'), { recursive: true });
  await runGit(repo, gitEnv, ['init', '-q', '-b', 'main']);
  await runGit(repo, gitEnv, ['config', 'maintenance.auto', 'false']);
  await copyFile(join(import.meta.dir, 'lint.sh'), join(repo, 'scripts', 'lint.sh'));
  await copyFile(join(import.meta.dir, 'nix-image.sh'), join(repo, 'scripts', 'nix-image.sh'));
  await runGit(repo, gitEnv, ['add', 'scripts']);

  const pin = await Bun.file(join(import.meta.dir, 'nix-image.sh')).text();

  const image = pin.split("NIX_IMAGE='")[1]?.split("'")[0] ?? '';

  // a tool's container, up to the nixpkgs packages it names
  const shell = (volume: string) => [
    'run',
    '--rm',
    '-v',
    `${volume}:/nix`,
    '-v',
    `${repo}:/src:ro`,
    '-w',
    '/src',
    image,
    'nix',
    '--extra-experimental-features',
    'nix-command flakes',
    'shell',
    '--inputs-from',
    'path:/src/nixos',
  ];

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: 'scripts/lint.sh',
    cwd: repo,
    commands: ['dirname', 'git', 'sort'],
    env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    repo,
    gitEnv,
    shell,
  };
}

test('it lints the nix files under nixos with nixfmt and deadnix', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.repo, 'nixos', 'checks'), { recursive: true });
  await mkdir(join(ctx.repo, 'other'));
  await writeFile(join(ctx.repo, 'nixos', 'flake.nix'), '{ }\n');
  await writeFile(join(ctx.repo, 'nixos', 'checks', 'a.nix'), '{ }\n');
  await writeFile(join(ctx.repo, 'other', 'b.nix'), '{ }\n');

  const shell = ctx.shell('cloud-lint-store');

  const nixfmt = [
    shell,
    'nixpkgs#nixfmt',
    '-c',
    'nixfmt',
    '--check',
    'nixos/checks/a.nix',
    'nixos/flake.nix',
  ].flat();

  const deadnix = [
    shell,
    'nixpkgs#deadnix',
    '-c',
    'deadnix',
    '--fail',
    'nixos/checks/a.nix',
    'nixos/flake.nix',
  ].flat();

  createStubBin(ctx.stubDirectory, 'docker', { answers: [{ args: nixfmt }, { args: deadnix }] });

  const result = await runBashScript({ ...ctx, args: ['nix'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['docker', nixfmt].flat(), ['docker', deadnix].flat()]);
});

test('it lints every python file git lists with ruff check and ruff format', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.repo, 'nixos', 'checks'), { recursive: true });
  await mkdir(join(ctx.repo, 'ignored'));
  await mkdir(join(ctx.repo, '.claude', 'hooks'), { recursive: true });
  await writeFile(join(ctx.repo, '.gitignore'), '/ignored/\n');
  await writeFile(join(ctx.repo, 'nixos', 'checks', 'run-stub.py'), 'print()\n');
  await writeFile(join(ctx.repo, 'scripts', 'b.py'), 'print()\n');
  await writeFile(join(ctx.repo, 'ignored', 'c.py'), 'print()\n');
  await writeFile(join(ctx.repo, '.claude', 'hooks', 'd.py'), 'print()\n');
  await writeFile(join(ctx.repo, 'gone.py'), 'print()\n');
  await runGit(ctx.repo, ctx.gitEnv, ['add', 'gone.py', 'scripts/b.py']);
  await rm(join(ctx.repo, 'gone.py'));

  const shell = ctx.shell('cloud-lint-store');

  const check = [
    shell,
    'nixpkgs#ruff',
    '-c',
    'ruff',
    'check',
    '--no-cache',
    'nixos/checks/run-stub.py',
    'scripts/b.py',
  ].flat();

  const format = [
    shell,
    'nixpkgs#ruff',
    '-c',
    'ruff',
    'format',
    '--check',
    '--no-cache',
    'nixos/checks/run-stub.py',
    'scripts/b.py',
  ].flat();

  createStubBin(ctx.stubDirectory, 'docker', { answers: [{ args: check }, { args: format }] });

  const result = await runBashScript({ ...ctx, args: ['py'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['docker', check].flat(), ['docker', format].flat()]);
});

test('it runs in the store volume the environment names', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.repo, 'nixos'));
  await writeFile(join(ctx.repo, 'nixos', 'flake.nix'), '{ }\n');

  const shell = ctx.shell('ci-lint-store');
  const nixfmt = [shell, 'nixpkgs#nixfmt', '-c', 'nixfmt', '--check', 'nixos/flake.nix'].flat();
  const deadnix = [shell, 'nixpkgs#deadnix', '-c', 'deadnix', '--fail', 'nixos/flake.nix'].flat();

  createStubBin(ctx.stubDirectory, 'docker', { answers: [{ args: nixfmt }, { args: deadnix }] });

  const result = await runBashScript({
    ...ctx,
    args: ['nix'],
    env: { ...ctx.env, LINT_STORE_VOLUME: 'ci-lint-store' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['docker', nixfmt].flat(), ['docker', deadnix].flat()]);
});

test('it runs every tool of the kind then exits 1 when one failed', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.repo, 'nixos'));
  await writeFile(join(ctx.repo, 'nixos', 'flake.nix'), '{ }\n');

  const shell = ctx.shell('cloud-lint-store');
  const nixfmt = [shell, 'nixpkgs#nixfmt', '-c', 'nixfmt', '--check', 'nixos/flake.nix'].flat();
  const deadnix = [shell, 'nixpkgs#deadnix', '-c', 'deadnix', '--fail', 'nixos/flake.nix'].flat();

  createStubBin(ctx.stubDirectory, 'docker', {
    answers: [{ args: nixfmt, stdout: 'nixfmt: findings\n', exitCode: 1 }, { args: deadnix }],
  });

  const result = await runBashScript({ ...ctx, args: ['nix'] });

  expect(result).toStrictEqual({ exitCode: 1, stdout: 'nixfmt: findings\n', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['docker', nixfmt].flat(), ['docker', deadnix].flat()]);
});

test('it fails when there is no file of the kind', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'docker', { answers: [] });

  const result = await runBashScript({ ...ctx, args: ['py'] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'lint.sh: no py files to lint\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it rejects an unknown kind with its usage', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'docker', { answers: [] });

  const result = await runBashScript({ ...ctx, args: ['go'] });

  expect(result).toStrictEqual({ exitCode: 2, stdout: '', stderr: 'usage: lint.sh nix|py\n' });
  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it rejects a call without a kind with its usage', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'docker', { answers: [] });

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({ exitCode: 2, stdout: '', stderr: 'usage: lint.sh nix|py\n' });
  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
