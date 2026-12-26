import { expect, mock, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { refreshProd } from './refresh-prod.ts';
import { buildStubOpRunEnv } from './src/test-utils/build-stub-op-run-env.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';

async function setupTest() {
  const temp = createTempDir('refresh-prod-');
  const program = join(temp.path, 'program');
  const infra = join(program, 'infra');
  const answers: StubAnswer[] = [];
  const sleep = mock<(durationMs: number) => Promise<void>>(() => Promise.resolve());
  const envFile = join(program, '.env');

  await mkdir(infra, { recursive: true });
  await writeFile(envFile, 'ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n');

  const runner = buildStubStreamedRunner(
    buildStubOpRunEnv(envFile, { ONIDEL_API_KEY: 'onidel-key-1234' }),
    () => answers.shift(),
  );

  return {
    // what the build answers, then each refresh; the stand-in answers the mask's op run
    answers,
    sleep,
    calls: runner.calls,
    run: async (programDirectory = program) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const exitCode = await refreshProd({
        run: runner.run,
        clock: { sleep },
        program: programDirectory,
        githubActions: 'true',
        retryAttempts: '',
        retryDelay: '',
        printOut,
        printErr,
      });

      return {
        exitCode,
        stdout: printOut.mock.calls.flat().join(''),
        stderr: printErr.mock.calls.flat().join(''),
      };
    },

    // the calls the script makes
    build: { argv: ['bun', 'run', 'provider:build'], options: { cwd: program } },
    mask: {
      argv: ['op', 'run', '--no-masking', `--env-file=${envFile}`, '--', 'env', '-0'],
      options: {},
    },
    masks: `::add-mask::onidel-key-1234\nmask-deploy-secrets: masked 1 of the 1 values in ${envFile}\n`,
    refresh: {
      argv: [
        'op',
        'run',
        '--no-masking',
        '--env-file=../.env',
        '--',
        'pulumi',
        'refresh',
        '--stack',
        'prod',
        '--yes',
        '--skip-preview',
        '--suppress-outputs',
      ],
      options: { cwd: infra },
    },
  };
}

test('it builds the provider then refreshes the prod stack in infra', async () => {
  const ctx = await setupTest();

  ctx.answers.push({}, { stdout: 'Resources:\n    80 unchanged\n' });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.masks}Resources:\n    80 unchanged\n`,
    stderr: '',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([]);

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.mask,
    ctx.refresh,
  ]);
});

test('it refreshes again after a cloudflare api 502 to a get', async () => {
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
    stdout: `${ctx.masks}    error: failed to make http request: GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 502 Bad Gateway\nResources:\n    80 unchanged\n`,
    stderr:
      'retry-transient-pulumi: try 1 of 3 failed (exit 255) on an error a later try can pass; trying again in 60s\n',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([[60_000]]);

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.mask,
    ctx.refresh,
    ctx.refresh,
  ]);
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

test('it refuses a missing program', async () => {
  const ctx = await setupTest();
  const result = await ctx.run('');

  expect(result).toStrictEqual({ exitCode: 2, stdout: '', stderr: 'refresh-prod: set PROGRAM\n' });
  expect(ctx.calls).toStrictEqual([]);
});
