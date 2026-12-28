import { expect, mock, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, linkCommands, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { writeDriftCheckOutcome } from './drift-check-outcome.ts';
import { runHostDriftCheck, toRecordedOutcome } from './run-host-drift-check.ts';
import type { RunHostDriftCheckOptions } from './run-host-drift-check.ts';
import { runProcess } from './run-process.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';
import { createDriftCheckTree } from './src/test-utils/create-drift-check-tree.ts';

async function setupTest() {
  const temp = createTempDir('run-host-drift-check-');
  const credentialsDirectory = join(temp.path, 'credentials');
  const lockStatusFile = join(temp.path, 'lock-status');
  const outcomeRecordFile = join(temp.path, 'outcome');

  // what the check answers; by default it exits 0 and writes no outcome
  const check = mock<(outcomeFile: string) => StubAnswer | Promise<StubAnswer>>(() => ({}));

  await mkdir(credentialsDirectory);

  const runner = buildStubStreamedRunner((call) =>
    call.argv[0] === 'timeout' ? check(call.options.env?.['OUTCOME_FILE'] ?? '') : undefined,
  );

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    credentialsDirectory,
    lockStatusFile,
    outcomeRecordFile,
    credentials: join(credentialsDirectory, 'drift-check'),
    check,
    calls: runner.calls,
    readOutcome: () => readFile(outcomeRecordFile, 'utf8'),
    run: async (given: Readonly<Partial<RunHostDriftCheckOptions>> = {}) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const exitCode = await runHostDriftCheck({
        args: [],
        run: runner.run,
        credentialsDirectory,
        invocationID: '0a1b2c3d4e5f60718293a4b5c6d7e8f9',
        runHost: 'geoffcloud',
        lockStatusFile,
        outcomeRecordFile,
        writeOutcome: (outcome) => writeDriftCheckOutcome(outcomeRecordFile, outcome),
        checkTimeout: '',
        tempDirectory: temp.path,
        bun: '/run/example/bin/bun',
        checkScript: '/run/example/scripts/check-scheduled-drift.ts',
        env: { PATH: '/run/example/bin' },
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
  };
}

test.each([
  [{ exitCode: 0, outcome: '' }, 'none'],
  [{ exitCode: 0, outcome: 'clean' }, 'none'],
  [{ exitCode: 7, outcome: 'drift' }, 'drift'],
  [{ exitCode: 1, outcome: 'failed' }, 'failed'],
  [{ exitCode: 124, outcome: '' }, 'failed'],
  [{ exitCode: 1, outcome: 'drift' }, 'drift'],
] as const)('#toRecordedOutcome records %o as %s', (checked, outcome) => {
  expect(toRecordedOutcome(checked)).toBe(outcome);
});

test('it runs the check with every credential and records none when it finds no drift', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.credentials,
    [
      'PULUMI_BACKEND_URL=s3://example-state?endpoint=state.example.test',
      'AWS_ACCESS_KEY_ID=example-key-id',
      'AWS_SECRET_ACCESS_KEY=example-secret=with-equals',
      'PULUMI_CONFIG_PASSPHRASE=example passphrase',
      'CLOUDFLARE_API_TOKEN=example-cloudflare-token',
      'TAILSCALE_OAUTH_CLIENT_ID=example-client-id',
      'TAILSCALE_OAUTH_CLIENT_SECRET=example-client-secret',
      'TAILSCALE_TAILNET=example.test',
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '0\n');

  ctx.check.mockImplementation(async (outcomeFile) => {
    await writeFile(outcomeFile, 'clean\n');

    return { stdout: 'Resources:\n    61 unchanged\n' };
  });

  const result = await ctx.run();

  expect({ result, outcome: await ctx.readOutcome(), calls: ctx.calls }).toStrictEqual({
    result: {
      exitCode: 0,
      stdout: 'Resources:\n    61 unchanged\nrun-host-drift-check: no drift\n',
      stderr: 'run-host-drift-check: recorded the outcome none\n',
    },
    outcome: 'none\n',
    calls: [
      {
        argv: [
          'timeout',
          '2700',
          '/run/example/bin/bun',
          '--no-install',
          '/run/example/scripts/check-scheduled-drift.ts',
          '--suppress-outputs',
        ],
        stdin: '',
        options: {
          env: {
            PATH: '/run/example/bin',
            PULUMI_BACKEND_URL: 's3://example-state?endpoint=state.example.test',
            AWS_ACCESS_KEY_ID: 'example-key-id',
            AWS_SECRET_ACCESS_KEY: 'example-secret=with-equals',
            AWS_REGION: 'auto',
            PULUMI_CONFIG_PASSPHRASE: 'example passphrase',
            CLOUDFLARE_API_TOKEN: 'example-cloudflare-token',
            TAILSCALE_OAUTH_CLIENT_ID: 'example-client-id',
            TAILSCALE_OAUTH_CLIENT_SECRET: 'example-client-secret',
            TAILSCALE_TAILNET: 'example.test',
            OUTCOME_FILE: expect.toStartWith(ctx.tempDirectory),
          },
        },
      },
    ],
  });
});

test('it accepts an old credentials file with the webhook and never passes the webhook to the check', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.credentials,
    [
      'PULUMI_BACKEND_URL=s3://example-state?endpoint=state.example.test',
      'AWS_ACCESS_KEY_ID=example-key-id',
      'AWS_SECRET_ACCESS_KEY=example-secret',
      'PULUMI_CONFIG_PASSPHRASE=example-passphrase',
      'CLOUDFLARE_API_TOKEN=example-cloudflare-token',
      'TAILSCALE_OAUTH_CLIENT_ID=example-client-id',
      'TAILSCALE_OAUTH_CLIENT_SECRET=example-client-secret',
      'TAILSCALE_TAILNET=example.test',
      'ALERT_WEBHOOK_URL=https://discord.example/api/webhooks/1/example-token',
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '0\n');

  const result = await ctx.run();

  expect({
    exitCode: result.exitCode,
    webhook: ctx.calls[0]?.options.env?.['ALERT_WEBHOOK_URL'],
  }).toStrictEqual({ exitCode: 0, webhook: undefined });
});

test('it records drift and exits 7 when the refresh finds a change', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.credentials,
    [
      'PULUMI_BACKEND_URL=s3://example-state?endpoint=state.example.test',
      'AWS_ACCESS_KEY_ID=example-key-id',
      'AWS_SECRET_ACCESS_KEY=example-secret',
      'PULUMI_CONFIG_PASSPHRASE=example-passphrase',
      'CLOUDFLARE_API_TOKEN=example-cloudflare-token',
      'TAILSCALE_OAUTH_CLIENT_ID=example-client-id',
      'TAILSCALE_OAUTH_CLIENT_SECRET=example-client-secret',
      'TAILSCALE_TAILNET=example.test',
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '0\n');

  ctx.check.mockImplementation(async (outcomeFile) => {
    await writeFile(outcomeFile, 'drift\n');

    return { exitCode: 7, stdout: 'Resources:\n    ~ 1 to update\n' };
  });

  const result = await ctx.run();

  expect({ result, outcome: await ctx.readOutcome() }).toStrictEqual({
    result: {
      exitCode: 7,
      stdout: 'Resources:\n    ~ 1 to update\n',
      stderr: 'run-host-drift-check: recorded the outcome drift\n',
    },
    outcome: 'drift\n',
  });
});

test('it records failed and exits with the refresh s status when the refresh fails', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.credentials,
    [
      'PULUMI_BACKEND_URL=s3://example-state?endpoint=state.example.test',
      'AWS_ACCESS_KEY_ID=example-key-id',
      'AWS_SECRET_ACCESS_KEY=example-secret',
      'PULUMI_CONFIG_PASSPHRASE=example-passphrase',
      'CLOUDFLARE_API_TOKEN=example-cloudflare-token',
      'TAILSCALE_OAUTH_CLIENT_ID=example-client-id',
      'TAILSCALE_OAUTH_CLIENT_SECRET=example-client-secret',
      'TAILSCALE_TAILNET=example.test',
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '0\n');

  ctx.check.mockImplementation(async (outcomeFile) => {
    await writeFile(outcomeFile, 'failed\n');

    return { exitCode: 255 };
  });

  const result = await ctx.run();

  expect({ exitCode: result.exitCode, outcome: await ctx.readOutcome() }).toStrictEqual({
    exitCode: 255,
    outcome: 'failed\n',
  });
});

test('it records failed before the check when a deploy prod run held the lock past the wait', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.credentials,
    [
      'PULUMI_BACKEND_URL=s3://example-state?endpoint=state.example.test',
      'AWS_ACCESS_KEY_ID=example-key-id',
      'AWS_SECRET_ACCESS_KEY=example-secret',
      'PULUMI_CONFIG_PASSPHRASE=example-passphrase',
      'CLOUDFLARE_API_TOKEN=example-cloudflare-token',
      'TAILSCALE_OAUTH_CLIENT_ID=example-client-id',
      'TAILSCALE_OAUTH_CLIENT_SECRET=example-client-secret',
      'TAILSCALE_TAILNET=example.test',
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '75\n');

  const result = await ctx.run();

  expect({ result, outcome: await ctx.readOutcome(), calls: ctx.calls }).toStrictEqual({
    result: {
      exitCode: 1,
      stdout: '',
      stderr:
        'run-host-drift-check: a release job run held the prod lock past the wait\nrun-host-drift-check: recorded the outcome failed\n',
    },
    outcome: 'failed\n',
    calls: [],
  });
});

test('it records failed before the check when a credential is missing', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.credentials, 'PULUMI_BACKEND_URL=s3://example-state\n');
  await writeFile(ctx.lockStatusFile, '0\n');

  const result = await ctx.run();

  expect({ exitCode: result.exitCode, outcome: await ctx.readOutcome() }).toStrictEqual({
    exitCode: 1,
    outcome: 'failed\n',
  });
});

test('it records failed without printing the line when a line holds an unknown name', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.credentials, 'ONIDEL_API_KEY=example-onidel-key\n');

  const result = await ctx.run();

  expect({ result, outcome: await ctx.readOutcome() }).toStrictEqual({
    result: {
      exitCode: 1,
      stdout: '',
      stderr:
        'run-host-drift-check: line 1 of the credentials file holds no known name\nrun-host-drift-check: recorded the outcome failed\n',
    },
    outcome: 'failed\n',
  });
});

test('it records failed without a credentials file', async () => {
  const ctx = await setupTest();
  const result = await ctx.run();

  expect({ result, outcome: await ctx.readOutcome() }).toStrictEqual({
    result: {
      exitCode: 1,
      stdout: '',
      stderr: `run-host-drift-check: no credentials file at ${ctx.credentials}\nrun-host-drift-check: recorded the outcome failed\n`,
    },
    outcome: 'failed\n',
  });
});

test('it keeps the check s status and says so when it cannot write the outcome', async () => {
  const ctx = await setupTest();

  const result = await ctx.run({
    writeOutcome: () => Promise.reject(new Error('ENOSPC: no space left on device')),
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: [
      `run-host-drift-check: no credentials file at ${ctx.credentials}`,
      'run-host-drift-check: writing the outcome failed: ENOSPC: no space left on device',
      '',
    ].join('\n'),
  });
});

test.each([
  [{ invocationID: '' }, 'run-host-drift-check: set INVOCATION_ID\n'],
  [{ outcomeRecordFile: '' }, 'run-host-drift-check: set OUTCOME_RECORD_FILE\n'],
])('it refuses to run without an input (%o)', async (given, stderr) => {
  const ctx = await setupTest();
  const result = await ctx.run(given);

  expect({ result, calls: ctx.calls }).toStrictEqual({
    result: { exitCode: 2, stdout: '', stderr },
    calls: [],
  });
});

test('it rejects an argument with its usage', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({ args: ['--dry-run'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: run-host-drift-check.ts\n',
  });
});

test('it drops a nul from a credential, which would stop the check with an error that prints it', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.credentials,
    [
      'PULUMI_BACKEND_URL=s3://example-state?endpoint=state.example.test',
      'AWS_ACCESS_KEY_ID=example-key-id',
      'AWS_SECRET_ACCESS_KEY=example-secret',
      'PULUMI_CONFIG_PASSPHRASE=example\0-passphrase',
      'CLOUDFLARE_API_TOKEN=example-cloudflare-token',
      'TAILSCALE_OAUTH_CLIENT_ID=example-client-id',
      'TAILSCALE_OAUTH_CLIENT_SECRET=example-client-secret',
      'TAILSCALE_TAILNET=example.test',
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '0\n');

  await ctx.run();

  expect(ctx.calls[0]?.options.env?.['PULUMI_CONFIG_PASSPHRASE']).toBe('example-passphrase');
});

test('it records drift as a program from the host s tree without node_modules', async () => {
  const ctx = await setupTest();

  const scripts = createDriftCheckTree(join(ctx.tempDirectory, 'tree'));

  await writeFile(
    ctx.credentials,
    [
      'PULUMI_BACKEND_URL=s3://example-state?endpoint=state.example.test',
      'AWS_ACCESS_KEY_ID=example-key-id',
      'AWS_SECRET_ACCESS_KEY=example-secret',
      'PULUMI_CONFIG_PASSPHRASE=example-passphrase',
      'CLOUDFLARE_API_TOKEN=example-cloudflare-token',
      'TAILSCALE_OAUTH_CLIENT_ID=example-client-id',
      'TAILSCALE_OAUTH_CLIENT_SECRET=example-client-secret',
      'TAILSCALE_TAILNET=example.test',
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '0\n');

  createStubBin(ctx.stubDirectory, 'pulumi', {
    answers: [
      {
        args: [],
        exitCode: 7,
        stdout: 'Resources:\n    ~ 1 to update\n    60 unchanged\n',
        stderr: 'error: no changes were expected for refresh but changes were proposed\n',
      },
    ],
    recordEnv: ['PULUMI_CONFIG_PASSPHRASE'],
  });

  linkCommands(ctx.stubDirectory, ['bash', 'timeout']);

  const result = await runProcess(
    [process.execPath, '--no-install', join(scripts, 'run-host-drift-check.ts')],
    {
      cwd: ctx.tempDirectory,
      env: {
        PATH: ctx.stubDirectory,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        CREDENTIALS_DIRECTORY: ctx.credentialsDirectory,
        INVOCATION_ID: '0a1b2c3d4e5f60718293a4b5c6d7e8f9',
        RUN_HOST: 'geoffcloud',
        LOCK_STATUS_FILE: ctx.lockStatusFile,
        OUTCOME_RECORD_FILE: ctx.outcomeRecordFile,
      },
    },
  );

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    outcome: await ctx.readOutcome(),
    calls: readStubCalls(ctx.stubDirectory).map((call) => call.name),
  }).toStrictEqual({
    exitCode: 7,
    stderr: 'run-host-drift-check: recorded the outcome drift\n',
    outcome: 'drift\n',
    calls: ['pulumi'],
  });
});

test('it ends a check that hangs after its timeout, lets pulumi stop cleanly and records failed', async () => {
  const ctx = await setupTest();

  const scripts = createDriftCheckTree(join(ctx.tempDirectory, 'tree'));

  await writeFile(
    ctx.credentials,
    [
      'PULUMI_BACKEND_URL=s3://example-state?endpoint=state.example.test',
      'AWS_ACCESS_KEY_ID=example-key-id',
      'AWS_SECRET_ACCESS_KEY=example-secret',
      'PULUMI_CONFIG_PASSPHRASE=example-passphrase',
      'CLOUDFLARE_API_TOKEN=example-cloudflare-token',
      'TAILSCALE_OAUTH_CLIENT_ID=example-client-id',
      'TAILSCALE_OAUTH_CLIENT_SECRET=example-client-secret',
      'TAILSCALE_TAILNET=example.test',
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '0\n');
  await mkdir(ctx.stubDirectory, { recursive: true });

  // a plain script, because createStubBin's stand-in passes a signal of the group on a second time
  await writeFile(
    join(ctx.stubDirectory, 'pulumi'),
    [
      '#!/bin/bash',
      '/bin/sleep 30 > /dev/null 2>&1 &',
      `trap 'kill "$!" 2> /dev/null; echo "refresh canceled"; exit 1' TERM`,
      'echo Refreshing',
      'wait',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );

  linkCommands(ctx.stubDirectory, ['bash', 'timeout']);

  const result = await runProcess(
    [process.execPath, '--no-install', join(scripts, 'run-host-drift-check.ts')],
    {
      cwd: ctx.tempDirectory,
      env: {
        PATH: ctx.stubDirectory,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        CREDENTIALS_DIRECTORY: ctx.credentialsDirectory,
        INVOCATION_ID: '0a1b2c3d4e5f60718293a4b5c6d7e8f9',
        RUN_HOST: 'geoffcloud',
        LOCK_STATUS_FILE: ctx.lockStatusFile,
        OUTCOME_RECORD_FILE: ctx.outcomeRecordFile,
        CHECK_TIMEOUT: '1',
      },
    },
  );

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
    outcome: await ctx.readOutcome(),
  }).toStrictEqual({
    exitCode: 124,
    stdout: 'Refreshing\nrefresh canceled\n',
    stderr: 'run-host-drift-check: recorded the outcome failed\n',
    outcome: 'failed\n',
  });
});
