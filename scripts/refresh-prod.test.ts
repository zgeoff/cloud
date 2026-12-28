import { expect, mock, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { probeDirectory } from './probe-directory.ts';
import { refreshProd } from './refresh-prod.ts';
import { buildStubOpRunEnv } from './src/test-utils/build-stub-op-run-env.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';

// the retry checks the folder it runs in on disk, so the program's infra folder is real
async function setupTest() {
  const temp = createTempDir('refresh-prod-');
  const program = join(temp.path, 'program');
  const infra = join(program, 'infra');
  const envFile = join(program, '.env');
  const answers: StubAnswer[] = [];
  const sleep = mock<(durationMs: number) => Promise<void>>(() => Promise.resolve());

  // what op's resolve answers, which a test may change before the run
  const resolved: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    ONIDEL_API_KEY: 'onidel-key-1234',
  };

  await mkdir(infra, { recursive: true });

  const runner = buildStubStreamedRunner(
    (call) => buildStubOpRunEnv(envFile, resolved)(call),
    () => answers.shift(),
  );

  return {
    // what the build answers, then each refresh
    answers,
    resolved,
    sleep,
    calls: runner.calls,
    run: async (given: Readonly<{ program?: string }> = {}) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const exitCode = await refreshProd({
        run: runner.run,
        clock: { sleep },
        readText: (path) =>
          path === envFile
            ? Promise.resolve('ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n')
            : Promise.reject(new Error(`ENOENT: no such file or directory, open '${path}'`)),
        probeDirectory,
        program,
        githubActions: 'true',
        retryAttempts: '',
        retryDelay: '',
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
    resolve: [
      'op',
      'run',
      '--no-masking',
      `--env-file=${envFile}`,
      '--',
      'bun',
      '--print',
      'JSON.stringify(process.env)',
    ],
    masks: '::add-mask::onidel-key-1234\n',
    masked: `mask-deploy-secrets: masked 1 of the 1 values in ${envFile}\n`,

    // in the environment op resolved, with no op run of its own, whose masking races
    refresh: {
      argv: [
        'pulumi',
        'refresh',
        '--stack',
        'prod',
        '--yes',
        '--run-program',
        '--skip-preview',
        '--suppress-outputs',
      ],
      options: { cwd: infra, env: resolved },
    },
  };
}

test('it builds the provider, masks the secrets, then refreshes in the resolved environment', async () => {
  const ctx = await setupTest();

  ctx.answers.push({}, { stdout: 'Resources:\n    80 unchanged\n' });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.masks}${ctx.masked}Resources:\n    80 unchanged\n`,
    stderr: ctx.masks,
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([]);

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    { argv: ctx.resolve, options: {} },
    ctx.refresh,
  ]);
});

test('it refreshes again in the same environment after a cloudflare api 502 to a get', async () => {
  const ctx = await setupTest();

  ctx.answers.push(
    {},
    {
      exitCode: 255,
      stderr:
        '    error: failed to make http request: GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 502 Bad Gateway\n',
    },
    { stdout: 'Resources:\n    80 unchanged\n' },
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.masks}${ctx.masked}    error: failed to make http request: GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 502 Bad Gateway\nResources:\n    80 unchanged\n`,
    stderr: `${ctx.masks}retry-transient-pulumi: try 1 of 3 failed (exit 255) on an error a later try can pass; trying again in 60s\n`,
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([[60_000]]);

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    { argv: ctx.resolve, options: {} },
    ctx.refresh,
    ctx.refresh,
  ]);
});

test('it refreshes nothing when op leaves a named value unset', async () => {
  const ctx = await setupTest();

  delete ctx.resolved['ONIDEL_API_KEY'];
  ctx.answers.push({});

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'mask-deploy-secrets: op run set no ONIDEL_API_KEY\n',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([]);
  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.build.argv, ctx.resolve]);
});

test('it stops before the refresh with the build s status when the provider build fails', async () => {
  const ctx = await setupTest();

  ctx.answers.push({ exitCode: 4, stderr: 'go: build failed\n' });

  const result = await ctx.run();

  expect(result).toStrictEqual({ exitCode: 4, stdout: '', stderr: 'go: build failed\n' });
  expect(ctx.sleep.mock.calls).toStrictEqual([]);

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
  ]);
});

test('it fails with no call when the program has no infra directory', async () => {
  const ctx = await setupTest();

  const missing = join(ctx.build.options.cwd, '..', 'other');

  const result = await ctx.run({ program: missing });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: `refresh-prod: no directory at ${join(missing, 'infra')}\n`,
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it refuses a missing program', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({ program: '' });

  expect(result).toStrictEqual({ exitCode: 2, stdout: '', stderr: 'refresh-prod: set PROGRAM\n' });
  expect(ctx.calls).toStrictEqual([]);
});
