import { expect, mock, test } from 'bun:test';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readGitEnv, runGit } from '@zgeoff/testing/git';
import { lint } from './lint.ts';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubHandler } from './src/test-utils/build-stub-runner.ts';

// Each tool exits 1 on findings, checked on 2026-10-14 through `docker run` with nixpkgs' nixfmt
// 1.5.0, deadnix 1.3.2 and ruff 0.15.14. The script lints a copy of the pin, never the real repo.
async function setupTest() {
  const temp = createTempDir('lint-');
  const repo = join(temp.path, 'repo');
  const gitEnv = readGitEnv(join(temp.path, 'home'));
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  await mkdir(join(repo, 'scripts'), { recursive: true });
  await runGit(repo, gitEnv, ['init', '-q', '-b', 'main']);
  await runGit(repo, gitEnv, ['config', 'maintenance.auto', 'false']);
  await copyFile(join(import.meta.dir, 'nix-image.sh'), join(repo, 'scripts', 'nix-image.sh'));
  await runGit(repo, gitEnv, ['add', 'scripts']);

  const pin = await Bun.file(join(import.meta.dir, 'nix-image.sh')).text();

  const image = pin.split("NIX_IMAGE='")[1]?.split("'")[0] ?? '';

  // a tool's container, up to the nixpkgs packages it names
  const shell = (volume: string) => [
    'docker',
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

  const stringEnv = Object.fromEntries(
    Object.entries(gitEnv).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])),
  );

  return {
    repo,
    gitEnv,
    image,
    pull: ['bash', join(import.meta.dir, 'pull-nix-image.sh'), '-i', image],
    shell,
    printOut,
    printErr,

    // runs the lint over the real git listing, with docker answered by the handler
    run: async (args: readonly string[], volume: string, ...docker: readonly StubHandler[]) => {
      const runner = buildStubRunner(buildRealProgramHandler(['git'], stringEnv), ...docker);

      const exitCode = await lint({
        args,
        repo,
        nixImagePath: join(repo, 'scripts', 'nix-image.sh'),
        volume,
        run: runner.run,
        runAttached: runner.run,
        printOut,
        printErr,
      });

      return {
        exitCode,
        docker: runner.calls.map((call) => call.argv).filter((argv) => argv[0] === 'docker'),
        calls: runner.calls,
      };
    },
  };
}

test('it lints the nix files under nixos with nixfmt and deadnix', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.repo, 'nixos', 'checks'), { recursive: true });
  await mkdir(join(ctx.repo, 'other'));
  await writeFile(join(ctx.repo, 'nixos', 'flake.nix'), '{ }\n');
  await writeFile(join(ctx.repo, 'nixos', 'checks', 'a.nix'), '{ }\n');
  await writeFile(join(ctx.repo, 'other', 'b.nix'), '{ }\n');

  const result = await ctx.run(['nix'], '', () => ({}));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.docker).toStrictEqual(
    [
      ['nixfmt', '--check'],
      ['deadnix', '--fail'],
    ].map((command) =>
      [
        ctx.shell('cloud-lint-store'),
        [`nixpkgs#${command[0]}`, '-c'],
        command,
        ['nixos/checks/a.nix', 'nixos/flake.nix'],
      ].flat(),
    ),
  );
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

  const result = await ctx.run(['py'], '', () => ({}));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.docker).toStrictEqual(
    [
      ['ruff', 'check', '--no-cache'],
      ['ruff', 'format', '--check', '--no-cache'],
    ].map((command) =>
      [
        ctx.shell('cloud-lint-store'),
        ['nixpkgs#ruff', '-c'],
        command,
        ['nixos/checks/run-stub.py', 'scripts/b.py'],
      ].flat(),
    ),
  );
});

test('it runs in the store volume the environment names', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.repo, 'nixos'));
  await writeFile(join(ctx.repo, 'nixos', 'flake.nix'), '{ }\n');

  const result = await ctx.run(['nix'], 'ci-lint-store', () => ({}));

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.docker).toStrictEqual(
    [
      ['nixfmt', '--check'],
      ['deadnix', '--fail'],
    ].map((command) =>
      [
        ctx.shell('ci-lint-store'),
        [`nixpkgs#${command[0]}`, '-c'],
        command,
        ['nixos/flake.nix'],
      ].flat(),
    ),
  );
});

test('it runs every tool of the kind then exits 1 when one failed', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.repo, 'nixos'));
  await writeFile(join(ctx.repo, 'nixos', 'flake.nix'), '{ }\n');

  const result = await ctx.run(['nix'], '', (call) =>
    call.argv.includes('nixfmt') ? { stdout: 'nixfmt: findings\n', exitCode: 1 } : {},
  );

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 1, stdout: 'nixfmt: findings\n', stderr: '' });

  expect(result.docker).toStrictEqual(
    [
      ['nixfmt', '--check'],
      ['deadnix', '--fail'],
    ].map((command) =>
      [
        ctx.shell('cloud-lint-store'),
        [`nixpkgs#${command[0]}`, '-c'],
        command,
        ['nixos/flake.nix'],
      ].flat(),
    ),
  );
});

test('it pulls the pinned image in the checkout before the first tool', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.repo, 'nixos'));
  await writeFile(join(ctx.repo, 'nixos', 'flake.nix'), '{ }\n');

  const result = await ctx.run(['nix'], '', (call) =>
    Bun.deepEquals(call.argv, ctx.pull) || call.argv[0] === 'docker' ? {} : undefined,
  );

  expect(
    result.calls
      .filter((call) => call.argv[0] !== 'git')
      .map((call) => ({ argv: call.argv, cwd: call.options.cwd })),
  ).toStrictEqual(
    [
      ctx.pull,
      ...[
        ['nixfmt', '--check'],
        ['deadnix', '--fail'],
      ].map((command) =>
        [
          ctx.shell('cloud-lint-store'),
          [`nixpkgs#${command[0]}`, '-c'],
          command,
          ['nixos/flake.nix'],
        ].flat(),
      ),
    ].map((argv) => ({ argv, cwd: ctx.repo })),
  );
});

test('it runs no tool and fails with the pull when the image fails to pull', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.repo, 'nixos'));
  await writeFile(join(ctx.repo, 'nixos', 'flake.nix'), '{ }\n');

  const result = await ctx.run(['nix'], '', (call) =>
    Bun.deepEquals(call.argv, ctx.pull) ? { stderr: 'pull failed\n', exitCode: 1 } : undefined,
  );

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 1, stdout: '', stderr: 'pull failed\n' });

  expect(result.docker).toStrictEqual([]);
});

test('it fails when there is no file of the kind', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['py'], '');

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 1, stdout: '', stderr: 'lint.ts: no py files to lint\n' });

  expect(result.docker).toStrictEqual([]);
});

test('it rejects an unknown kind with its usage', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['go'], '');

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 2, stdout: '', stderr: 'usage: lint.ts nix|py\n' });

  expect(result.calls).toStrictEqual([]);
});

test('it rejects a call without a kind with its usage', async () => {
  const ctx = await setupTest();
  const result = await ctx.run([], '');

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 2, stdout: '', stderr: 'usage: lint.ts nix|py\n' });

  expect(result.calls).toStrictEqual([]);
});
