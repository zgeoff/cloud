import { expect, mock, test } from 'bun:test';
import { applyProd } from './apply-prod.ts';
import { buildStubOpRunEnv } from './src/test-utils/build-stub-op-run-env.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';

function setupTest() {
  const program = '/work/program';
  const envFile = '/work/program/.env';
  const env = { PATH: '/usr/bin:/bin', ONIDEL_API_KEY: 'onidel-key-1234' };
  const answers: StubAnswer[] = [];
  const runner = buildStubStreamedRunner(buildStubOpRunEnv(envFile, env), () => answers.shift());

  return {
    // what the build answers, then the apply; the stand-in answers op's resolve of the env file
    answers,
    calls: runner.calls,
    run: async (
      given: Readonly<{ program?: string; githubActions?: string; directories?: string[] }> = {},
    ) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();
      const directories = given.directories ?? ['/work/program/infra'];

      const exitCode = await applyProd({
        run: runner.run,
        readText: (path) =>
          path === envFile
            ? Promise.resolve('ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n')
            : Promise.reject(new Error(`ENOENT: no such file or directory, open '${path}'`)),
        probeDirectory: (path) => Promise.resolve(directories.includes(path)),
        program,
        githubActions: 'true',
        printOut,
        printErr,
        ...given,
      });

      return {
        exitCode,
        stdout: printOut.mock.calls.flat().join(''),
        stderr: printErr.mock.calls.flat().join(''),
      };
    },

    // the calls the script makes
    build: { argv: ['bun', 'run', 'provider:build'], options: { cwd: program } },
    resolve: {
      argv: [
        'op',
        'run',
        '--no-masking',
        `--env-file=${envFile}`,
        '--',
        'bun',
        '--print',
        'JSON.stringify(process.env)',
      ],
      options: {},
    },
    masks: '::add-mask::onidel-key-1234\n',
    masked: `mask-deploy-secrets: masked 1 of the 1 values in ${envFile}\n`,

    // in the environment op resolved, with no op run of its own, whose masking races
    apply: {
      argv: ['pulumi', 'up', '--stack', 'prod', '--yes', '--skip-preview', '--suppress-outputs'],
      options: { cwd: '/work/program/infra', env },
    },
  };
}

test('it builds the provider, masks the secrets, then applies in the resolved environment', async () => {
  const ctx = setupTest();

  ctx.answers.push({}, { stdout: 'Resources:\n    80 unchanged\n' });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.masks}${ctx.masked}Resources:\n    80 unchanged\n`,
    stderr: ctx.masks,
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.resolve,
    ctx.apply,
  ]);
});

test('it fails with the apply s status and never applies again', async () => {
  const ctx = setupTest();

  ctx.answers.push(
    {},
    {
      exitCode: 255,
      stderr:
        '    error: failed to make http request: GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 502 Bad Gateway\n',
    },
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: `${ctx.masks}${ctx.masked}`,
    stderr: `${ctx.masks}    error: failed to make http request: GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 502 Bad Gateway\n`,
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.resolve,
    ctx.apply,
  ]);
});

test('it stops before the apply with the build s status when the provider build fails', async () => {
  const ctx = setupTest();

  ctx.answers.push({ exitCode: 4, stderr: 'go: build failed\n' });

  const result = await ctx.run();

  expect(result).toStrictEqual({ exitCode: 4, stdout: '', stderr: 'go: build failed\n' });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
  ]);
});

test('it applies nothing outside github actions, where nothing would hide the values', async () => {
  const ctx = setupTest();

  ctx.answers.push({});

  const result = await ctx.run({ githubActions: '' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'mask-deploy-secrets: GITHUB_ACTIONS is not true, so no runner would hide the values\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
  ]);
});

test('it fails with no call when the program has no infra directory', async () => {
  const ctx = setupTest();

  const result = await ctx.run({ directories: ['/work/program'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'apply-prod: no directory at /work/program/infra\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it refuses a missing program', async () => {
  const ctx = setupTest();

  const result = await ctx.run({ program: '' });

  expect(result).toStrictEqual({ exitCode: 2, stdout: '', stderr: 'apply-prod: set PROGRAM\n' });
  expect(ctx.calls).toStrictEqual([]);
});
