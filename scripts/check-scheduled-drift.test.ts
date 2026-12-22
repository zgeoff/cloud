import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

function setupTest() {
  const temp = createTempDir('check-scheduled-drift-');
  const stubDirectory = join(temp.path, 'bin');
  const infra = join(import.meta.dir, '..', 'infra');

  createStubBin(stubDirectory, 'sleep');

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'check-scheduled-drift.sh'),
    commands: ['bash', 'dirname', 'mktemp', 'rm', 'tee', 'grep', 'cat'],
    outcome: join(temp.path, 'outcome'),

    // the calls the script makes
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
      cwd: infra,
    },
    pause: { argv: ['sleep', '60'], cwd: infra },
  };
}

test('it writes outcome clean and exits 0 when the refresh finds no change', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'pulumi', {
    answers: [{ args: [], stdout: 'Resources:\n    61 unchanged\n' }],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['--suppress-outputs'],
    env: { OUTCOME_FILE: ctx.outcome },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'Resources:\n    61 unchanged\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([{ argv: [...ctx.refresh.argv, '--suppress-outputs'], cwd: ctx.refresh.cwd }]);

  const outcome = await readFile(ctx.outcome, 'utf8');

  expect(outcome).toBe('clean\n');
});

test('it writes outcome drift and exits 7 when the refresh finds a change', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'pulumi', {
    answers: [
      {
        args: [],
        exitCode: 7,
        stdout: 'Resources:\n    ~ 1 to update\n    60 unchanged\n',
        stderr: 'error: no changes were expected for refresh but changes were proposed\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [], env: { OUTCOME_FILE: ctx.outcome } });

  expect(result).toStrictEqual({
    exitCode: 7,
    stdout:
      'Resources:\n    ~ 1 to update\n    60 unchanged\nerror: no changes were expected for refresh but changes were proposed\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([ctx.refresh]);

  const outcome = await readFile(ctx.outcome, 'utf8');

  expect(outcome).toBe('drift\n');
});

test('it writes outcome failed and exits with the refresh s status on any other error', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'pulumi', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stderr:
          'error: get stack secrets manager: passphrase must be set with PULUMI_CONFIG_PASSPHRASE or PULUMI_CONFIG_PASSPHRASE_FILE environment variables\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [], env: { OUTCOME_FILE: ctx.outcome } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout:
      'error: get stack secrets manager: passphrase must be set with PULUMI_CONFIG_PASSPHRASE or PULUMI_CONFIG_PASSPHRASE_FILE environment variables\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([ctx.refresh]);

  const outcome = await readFile(ctx.outcome, 'utf8');

  expect(outcome).toBe('failed\n');
});

test('it runs the refresh again after a failed plugin download and writes the last try s outcome', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'pulumi', {
    answers: [
      {
        args: [],
        exitCode: 255,
        stderr:
          'error: Could not automatically download and install resource plugin pulumi-resource-cloudflare\n',
      },
      { args: [], stdout: 'Resources:\n    61 unchanged\n' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [], env: { OUTCOME_FILE: ctx.outcome } });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'error: Could not automatically download and install resource plugin pulumi-resource-cloudflare\nResources:\n    61 unchanged\n',
    stderr:
      'retry-transient-pulumi: try 1 of 3 failed (exit 255) on an error a later try can pass; trying again in 60s\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([ctx.refresh, ctx.pause, ctx.refresh]);

  const outcome = await readFile(ctx.outcome, 'utf8');

  expect(outcome).toBe('clean\n');
});

test('it refuses to run without an outcome file', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'pulumi', {
    answers: [],
  });

  const result = await runBashScript({ ...ctx, args: [], env: {} });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'check-scheduled-drift: set OUTCOME_FILE\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
