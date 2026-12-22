import { expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('refresh-prod-');
  const stubDirectory = join(temp.path, 'bin');
  const repo = join(temp.path, 'repo');
  const program = join(repo, 'program');
  const infra = join(program, 'infra');

  await mkdir(infra, { recursive: true });

  createStubBin(stubDirectory, 'sleep');

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'refresh-prod.sh'),
    commands: ['bash', 'dirname', 'mktemp', 'rm', 'tee', 'grep', 'cat'],
    cwd: repo,

    // the calls the script makes
    build: { argv: ['bun', 'run', 'provider:build'], cwd: program },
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
        '--skip-preview',
        '--suppress-outputs',
      ],
      cwd: infra,
    },
    pause: { argv: ['sleep', '60'], cwd: infra },
  };
}

test('it builds the provider then refreshes the prod stack in infra', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', { answers: [{ args: ['run', 'provider:build'] }] });

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [{ args: [], stdout: 'Resources:\n    80 unchanged\n' }],
  });

  const result = await runBashScript({ ...ctx, args: [], env: { PROGRAM: 'program' } });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'Resources:\n    80 unchanged\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([ctx.build, ctx.refresh]);
});

test('it refreshes again after a cloudflare api 502 to a get', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', { answers: [{ args: ['run', 'provider:build'] }] });

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: [],
        exitCode: 255,
        stderr:
          '    error: failed to make http request: GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 502 Bad Gateway\n',
      },
      { args: [], stdout: 'Resources:\n    80 unchanged\n' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [], env: { PROGRAM: 'program' } });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      '    error: failed to make http request: GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 502 Bad Gateway\nResources:\n    80 unchanged\n',
    stderr:
      'retry-transient-pulumi: try 1 of 3 failed (exit 255) on an error a later try can pass; trying again in 60s\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([ctx.build, ctx.refresh, ctx.pause, ctx.refresh]);
});

test('it stops before the refresh with the build s status when the provider build fails', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [{ args: ['run', 'provider:build'], exitCode: 4, stderr: 'go: build failed\n' }],
  });

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });

  const result = await runBashScript({ ...ctx, args: [], env: { PROGRAM: 'program' } });

  expect(result).toStrictEqual({ exitCode: 4, stdout: '', stderr: 'go: build failed\n' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([ctx.build]);
});

test('it refuses a missing program', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', { answers: [] });
  createStubBin(ctx.stubDirectory, 'op', { answers: [] });

  const result = await runBashScript({ ...ctx, args: [], env: {} });

  expect(result).toStrictEqual({ exitCode: 2, stdout: '', stderr: 'refresh-prod: set PROGRAM\n' });
  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
