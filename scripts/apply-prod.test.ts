import { expect, mock, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { applyProd } from './apply-prod.ts';
import { buildStubOpRunEnv } from './src/test-utils/build-stub-op-run-env.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';

async function setupTest() {
  const temp = createTempDir('apply-prod-');
  const program = join(temp.path, 'program');
  const infra = join(program, 'infra');
  const answers: StubAnswer[] = [];
  const envFile = join(program, '.env');

  await mkdir(infra, { recursive: true });
  await writeFile(envFile, 'ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n');

  const runner = buildStubStreamedRunner(
    buildStubOpRunEnv(envFile, { ONIDEL_API_KEY: 'onidel-key-1234' }),
    () => answers.shift(),
  );

  return {
    // what the build answers, then the apply; the stand-in answers the mask's op run
    answers,
    calls: runner.calls,
    run: async (programDirectory = program, githubActions = 'true') => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const exitCode = await applyProd({
        run: runner.run,
        program: programDirectory,
        githubActions,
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

    // op's masking stays off: it races and kills the run, and mask-deploy-secrets.ts masks instead
    apply: {
      argv: [
        'op',
        'run',
        '--no-masking',
        '--env-file=../.env',
        '--',
        'pulumi',
        'up',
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

test('it builds the provider then applies the prod stack in infra with op s masking off', async () => {
  const ctx = await setupTest();

  ctx.answers.push({}, { stdout: 'Resources:\n    80 unchanged\n' });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.masks}Resources:\n    80 unchanged\n`,
    stderr: '',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.mask,
    ctx.apply,
  ]);
});

test('it fails with the apply s status and never applies again', async () => {
  const ctx = await setupTest();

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
    stdout: ctx.masks,
    stderr:
      '    error: failed to make http request: GET "https://api.cloudflare.com/client/v4/accounts/0a1b2c3d/access/apps/5f6e7d8c": 502 Bad Gateway\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.mask,
    ctx.apply,
  ]);
});

test('it stops before the apply with the build s status when the provider build fails', async () => {
  const ctx = await setupTest();

  ctx.answers.push({ exitCode: 4, stderr: 'go: build failed\n' });

  const result = await ctx.run();

  expect(result).toStrictEqual({ exitCode: 4, stdout: '', stderr: 'go: build failed\n' });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
  ]);
});

test('it applies nothing outside github actions, where nothing would hide the values', async () => {
  const ctx = await setupTest();

  ctx.answers.push({});

  const result = await ctx.run(undefined, '');

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'mask-deploy-secrets: GITHUB_ACTIONS is not true, so no runner would hide the values; run op run without --no-masking instead\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
  ]);
});

test('it refuses a missing program', async () => {
  const ctx = await setupTest();
  const result = await ctx.run('');

  expect(result).toStrictEqual({ exitCode: 2, stdout: '', stderr: 'apply-prod: set PROGRAM\n' });
  expect(ctx.calls).toStrictEqual([]);
});
