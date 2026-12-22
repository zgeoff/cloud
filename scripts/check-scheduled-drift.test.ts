import { expect, mock, test } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { checkScheduledDrift } from './check-scheduled-drift.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';

async function setupTest() {
  const temp = createTempDir('check-scheduled-drift-');
  const infra = join(temp.path, 'infra');
  const outcome = join(temp.path, 'outcome');
  const answers: StubAnswer[] = [];
  const sleep = mock<(durationMs: number) => Promise<void>>(() => Promise.resolve());

  await mkdir(infra);

  const runner = buildStubStreamedRunner(() => answers.shift());

  return {
    outcome,

    // what pulumi answers, one try after another
    answers,
    sleep,
    calls: runner.calls,
    run: async (args: readonly string[], outcomeFile = outcome) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const exitCode = await checkScheduledDrift({
        args,
        run: runner.run,
        clock: { sleep },
        root: temp.path,
        outcomeFile,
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

    // the call the script makes
    refresh: {
      argv: [
        'pulumi',
        'refresh',
        '--stack',
        'prod',
        '--preview-only',
        '--expect-no-changes',
        '--non-interactive',
        '--exclude',
        'urn:pulumi:prod::geoff-cloud::**onidel:index:**',
        '--exclude',
        'urn:pulumi:prod::geoff-cloud::**kubernetes:**',
      ],
      options: { cwd: infra },
    },
  };
}

test('it writes outcome clean and exits 0 when the refresh finds no change', async () => {
  const ctx = await setupTest();

  ctx.answers.push({ stdout: 'Resources:\n    61 unchanged\n' });

  const result = await ctx.run(['--suppress-outputs']);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'Resources:\n    61 unchanged\n',
    stderr: '',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([]);

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    { argv: [...ctx.refresh.argv, '--suppress-outputs'], options: ctx.refresh.options },
  ]);

  const outcome = await readFile(ctx.outcome, 'utf8');

  expect(outcome).toBe('clean\n');
});

test('it writes outcome drift and exits 7 when the refresh finds a change', async () => {
  const ctx = await setupTest();

  ctx.answers.push({
    exitCode: 7,
    stdout: 'Resources:\n    ~ 1 to update\n    60 unchanged\n',
    stderr: 'error: no changes were expected for refresh but changes were proposed\n',
  });

  const result = await ctx.run([]);

  expect(result).toStrictEqual({
    exitCode: 7,
    stdout:
      'Resources:\n    ~ 1 to update\n    60 unchanged\nerror: no changes were expected for refresh but changes were proposed\n',
    stderr: '',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([]);

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.refresh,
  ]);

  const outcome = await readFile(ctx.outcome, 'utf8');

  expect(outcome).toBe('drift\n');
});

test('it writes outcome failed and exits with the refresh s status on any other error', async () => {
  const ctx = await setupTest();

  ctx.answers.push({
    exitCode: 1,
    stderr:
      'error: get stack secrets manager: passphrase must be set with PULUMI_CONFIG_PASSPHRASE or PULUMI_CONFIG_PASSPHRASE_FILE environment variables\n',
  });

  const result = await ctx.run([]);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout:
      'error: get stack secrets manager: passphrase must be set with PULUMI_CONFIG_PASSPHRASE or PULUMI_CONFIG_PASSPHRASE_FILE environment variables\n',
    stderr: '',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([]);

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.refresh,
  ]);

  const outcome = await readFile(ctx.outcome, 'utf8');

  expect(outcome).toBe('failed\n');
});

test('it runs the refresh again after a failed plugin download and writes the last try s outcome', async () => {
  const ctx = await setupTest();

  ctx.answers.push(
    {
      exitCode: 255,
      stderr:
        'error: Could not automatically download and install resource plugin pulumi-resource-cloudflare\n',
    },
    { stdout: 'Resources:\n    61 unchanged\n' },
  );

  const result = await ctx.run([]);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'error: Could not automatically download and install resource plugin pulumi-resource-cloudflare\nResources:\n    61 unchanged\n',
    stderr:
      'retry-transient-pulumi: try 1 of 3 failed (exit 255) on an error a later try can pass; trying again in 60s\n',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([[60_000]]);

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.refresh,
    ctx.refresh,
  ]);

  const outcome = await readFile(ctx.outcome, 'utf8');

  expect(outcome).toBe('clean\n');
});

test('it refuses to run without an outcome file', async () => {
  const ctx = await setupTest();
  const result = await ctx.run([], '');

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'check-scheduled-drift: set OUTCOME_FILE\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});
