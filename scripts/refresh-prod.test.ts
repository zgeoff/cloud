import { expect, mock, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { refreshProd } from './refresh-prod.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';

async function setupTest() {
  const temp = createTempDir('refresh-prod-');
  const program = join(temp.path, 'program');
  const infra = join(program, 'infra');
  const answers: StubAnswer[] = [];
  const sleep = mock<(durationMs: number) => Promise<void>>(() => Promise.resolve());

  await mkdir(infra, { recursive: true });

  const runner = buildStubStreamedRunner(() => answers.shift());

  return {
    // what the build answers, then each refresh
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
    refresh: {
      argv: [
        'op',
        'run',
        '--env-file=../.env',
        '--',
        'pulumi',
        'refresh',
        '--stack',
        'prod',
        '--yes',
        '--run-program',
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
    stdout: 'Resources:\n    80 unchanged\n',
    stderr: '',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([]);

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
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
    stdout:
      '    error: failed to make http request: GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 502 Bad Gateway\nResources:\n    80 unchanged\n',
    stderr:
      'retry-transient-pulumi: try 1 of 3 failed (exit 255) on an error a later try can pass; trying again in 60s\n',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([[60_000]]);

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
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
