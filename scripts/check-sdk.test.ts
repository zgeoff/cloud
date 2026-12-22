import { expect, mock, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readGitEnv, runGit } from '@zgeoff/testing/git';
import { checkSDK } from './check-sdk.ts';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';

// a committed sdk, checked with the real git; pulumi and sdk:gen are stand-ins
async function setupTest() {
  const temp = createTempDir('check-sdk-');
  const repo = join(temp.path, 'repo');
  const gitEnv = readGitEnv(join(temp.path, 'home'));
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  await mkdir(join(repo, 'infra'), { recursive: true });
  await mkdir(join(repo, 'sdk', 'onidel'), { recursive: true });

  await writeFile(
    join(repo, 'infra', 'package.json'),
    '{"dependencies":{"@pulumi/pulumi":"3.2.1"}}\n',
  );

  await writeFile(join(repo, 'sdk', 'onidel', 'index.ts'), 'export {};\n');
  await runGit(repo, gitEnv, ['init', '-q', '-b', 'main']);
  await runGit(repo, gitEnv, ['config', 'maintenance.auto', 'false']);
  await runGit(repo, gitEnv, ['add', '.']);
  await runGit(repo, gitEnv, ['commit', '-q', '-m', 'seed']);

  const stringEnv = Object.fromEntries(
    Object.entries(gitEnv).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])),
  );

  return {
    repo,
    printOut,
    printErr,

    // runs the check, whose sdk:gen does what the callback does
    check: async (
      pulumi: Readonly<StubAnswer>,
      generate: () => StubAnswer | Promise<StubAnswer> = () => ({}),
    ) => {
      const runner = buildStubRunner(
        (call) => (call.argv[0] === 'pulumi' ? pulumi : undefined),
        (call) => (call.argv[0] === 'bun' ? generate() : undefined),
        buildRealProgramHandler(['git'], stringEnv),
      );

      const exitCode = await checkSDK({
        repo,
        run: runner.run,
        runAttached: runner.run,
        printOut,
        printErr,
      });

      return { exitCode, commands: runner.calls.map((call) => call.argv.slice(0, 2).join(' ')) };
    },
  };
}

test('it passes silently when sdk:gen leaves the sdk as committed', async () => {
  const ctx = await setupTest();
  const result = await ctx.check({ stdout: 'v3.2.1\n' });

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(result.commands).toStrictEqual(['pulumi version', 'bun run', 'git diff', 'git ls-files']);
});

test('it warns about a pulumi cli at another version', async () => {
  const ctx = await setupTest();
  const result = await ctx.check({ stdout: 'v3.9.0\n' });

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: 'warning: Pulumi CLI v3.9.0, but CI generates the SDK with v3.2.1\n',
  });
});

test('it fails when sdk:gen changes a committed file', async () => {
  const ctx = await setupTest();

  const result = await ctx.check({ stdout: 'v3.2.1\n' }, async () => {
    await writeFile(join(ctx.repo, 'sdk', 'onidel', 'index.ts'), 'export const a = 1;\n');

    return {};
  });

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: expect.toInclude('+export const a = 1;'),
    stderr: 'sdk/onidel is stale: commit the regenerated SDK\n',
  });
});

test('it fails naming each file sdk:gen wrote that git does not track', async () => {
  const ctx = await setupTest();

  const result = await ctx.check({ stdout: 'v3.2.1\n' }, async () => {
    await writeFile(join(ctx.repo, 'sdk', 'onidel', 'new.ts'), 'export {};\n');

    return {};
  });

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'sdk:gen wrote files git does not track:\nsdk/onidel/new.ts\n',
  });
});

test.each([
  { failing: 'pulumi version', pulumi: { exitCode: 127 }, generate: {}, exitCode: 127 },
  { failing: 'sdk:gen', pulumi: { stdout: 'v3.2.1\n' }, generate: { exitCode: 4 }, exitCode: 4 },
])('it stops with the exit code of a failed $failing', async (row) => {
  const ctx = await setupTest();
  const result = await ctx.check(row.pulumi, () => row.generate);

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: row.exitCode, stdout: '', stderr: '' });

  expect(result.commands).not.toContain('git diff');
});
