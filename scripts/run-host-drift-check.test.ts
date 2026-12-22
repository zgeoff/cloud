import { expect, mock, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, linkCommands, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { startStubServer } from '@zgeoff/testing/server';
import { runHostDriftCheck } from './run-host-drift-check.ts';
import type { RunHostDriftCheckOptions } from './run-host-drift-check.ts';
import { runProcess } from './run-process.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';
import { createDriftCheckTree } from './src/test-utils/create-drift-check-tree.ts';
import { createStubLoopbackCurl } from './src/test-utils/create-stub-loopback-curl.ts';

async function setupTest() {
  const temp = createTempDir('run-host-drift-check-');
  const credentialsDirectory = join(temp.path, 'credentials');
  const lockStatusFile = join(temp.path, 'lock-status');

  // what the check answers; by default it never reaches its end, so it writes no outcome
  const check = mock<(outcomeFile: string) => StubAnswer | Promise<StubAnswer>>(() => ({}));
  const curl = mock<() => StubAnswer>(() => ({}));

  await mkdir(credentialsDirectory);

  const runner = buildStubStreamedRunner(
    (call) =>
      call.argv[0] === 'timeout' ? check(call.options.env?.['OUTCOME_FILE'] ?? '') : undefined,
    (call) => (call.argv[0] === 'curl' ? curl() : undefined),
  );

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    credentialsDirectory,
    lockStatusFile,
    credentials: join(credentialsDirectory, 'drift-check'),
    check,
    curl,
    calls: runner.calls,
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

    // the calls the script makes, with the webhook on stdin alone
    timeout: (seconds: string) => ({
      argv: [
        'timeout',
        seconds,
        '/run/example/bin/bun',
        '--no-install',
        '/run/example/scripts/check-scheduled-drift.ts',
        '--suppress-outputs',
      ],
      stdin: '',
    }),
    post: (what: string) => ({
      argv: [
        'curl',
        '-fsS',
        '--config',
        '-',
        '-H',
        'Content-Type: application/json',
        '--data',
        `{"content":"${what}: on geoffcloud: journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=0a1b2c3d4e5f60718293a4b5c6d7e8f9"}`,
      ],
      stdin: 'url = "https://discord.example/api/webhooks/1/example-token"\n',
    }),
  };
}

test('it runs the check with every credential but the webhook and posts nothing when it finds no drift', async () => {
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
      'ALERT_WEBHOOK_URL=https://discord.example/api/webhooks/1/example-token',
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '0\n');

  ctx.check.mockImplementation(async (outcomeFile) => {
    await writeFile(outcomeFile, 'clean\n');

    return { stdout: 'Resources:\n    61 unchanged\n' };
  });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'Resources:\n    61 unchanged\nrun-host-drift-check: no drift\n',
    stderr: '',
  });

  expect(ctx.calls).toStrictEqual([
    {
      ...ctx.timeout('2700'),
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
  ]);
});

test('it posts that the check found drift and exits 7 when the refresh finds a change', async () => {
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

  ctx.check.mockImplementation(async (outcomeFile) => {
    await writeFile(outcomeFile, 'drift\n');

    return {
      exitCode: 7,
      stdout:
        'Resources:\n    ~ 1 to update\n    60 unchanged\nerror: no changes were expected for refresh but changes were proposed\n',
    };
  });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 7,
    stdout:
      'Resources:\n    ~ 1 to update\n    60 unchanged\nerror: no changes were expected for refresh but changes were proposed\n',
    stderr: 'run-host-drift-check: posted the drift alert\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    ctx.timeout('2700'),
    ctx.post('The scheduled drift check found drift in prod'),
  ]);
});

test('it posts that the check failed and exits with the refresh s status when the refresh fails', async () => {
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

  ctx.check.mockImplementation(async (outcomeFile) => {
    await writeFile(outcomeFile, 'failed\n');

    return {
      exitCode: 255,
      stdout:
        'error: failed to load checkpoint: blob (key ".pulumi/stacks/geoff-cloud/prod.json") (code=Unknown): AccessDenied\n',
    };
  });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout:
      'error: failed to load checkpoint: blob (key ".pulumi/stacks/geoff-cloud/prod.json") (code=Unknown): AccessDenied\n',
    stderr: 'run-host-drift-check: posted the failed alert\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    ctx.timeout('2700'),
    ctx.post('The scheduled drift check failed'),
  ]);
});

test('it posts that the check failed when a provider plugin cannot start', async () => {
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

  ctx.check.mockImplementation(async (outcomeFile) => {
    await writeFile(outcomeFile, 'failed\n');

    return {
      exitCode: 255,
      stdout:
        'error: could not load provider for resource urn:pulumi:prod::geoff-cloud::example:index:Thing::example: failed to load plugin /var/lib/example/plugins/resource-example-v1.2.3/pulumi-resource-example: fork/exec /var/lib/example/plugins/resource-example-v1.2.3/pulumi-resource-example: permission denied\n',
    };
  });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout:
      'error: could not load provider for resource urn:pulumi:prod::geoff-cloud::example:index:Thing::example: failed to load plugin /var/lib/example/plugins/resource-example-v1.2.3/pulumi-resource-example: fork/exec /var/lib/example/plugins/resource-example-v1.2.3/pulumi-resource-example: permission denied\n',
    stderr: 'run-host-drift-check: posted the failed alert\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    ctx.timeout('2700'),
    ctx.post('The scheduled drift check failed'),
  ]);
});

test('it posts that the run failed when a step without its own alert fails', async () => {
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

  // a folder that does not exist, so the outcome file's folder can't be made in it
  const missing = join(ctx.tempDirectory, 'missing');

  const result = await ctx.run({ tempDirectory: missing });

  // mkdtemp ends the folder's name with six characters of its own
  expect({
    ...result,
    stderr: result.stderr.replace(/drift-check-\w{6}'/u, "drift-check-XXXXXX'"),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-host-drift-check: ENOENT: no such file or directory, mkdtemp '${missing}/drift-check-XXXXXX'\nrun-host-drift-check: the run failed (exit 1)\nrun-host-drift-check: posted the failed alert\n`,
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    ctx.post('The scheduled drift check failed'),
  ]);
});

test('it posts that the check failed and exits 124 when the check runs out of time', async () => {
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

  // coreutils' timeout exits 124 when its TERM ends the command; timeout --help
  ctx.check.mockReturnValue({ exitCode: 124 });

  const result = await ctx.run({ checkTimeout: '60' });

  expect(result).toStrictEqual({
    exitCode: 124,
    stdout: '',
    stderr: 'run-host-drift-check: posted the failed alert\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    ctx.timeout('60'),
    ctx.post('The scheduled drift check failed'),
  ]);
});

test('it keeps the check s status and says so when the alert fails', async () => {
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

  ctx.check.mockImplementation(async (outcomeFile) => {
    await writeFile(outcomeFile, 'drift\n');

    return {
      exitCode: 7,
      stdout: 'Resources:\n    ~ 1 to update\n',
    };
  });

  // curl -fsS on an HTTP error answer, after curl.se/docs/manpage.html (read 2026-10-14)
  ctx.curl.mockReturnValue({
    exitCode: 22,
    stderr: 'curl: (22) The requested URL returned error: 404\n',
  });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 7,
    stdout: 'Resources:\n    ~ 1 to update\n',
    stderr:
      'curl: (22) The requested URL returned error: 404\nrun-host-drift-check: the alert failed (exit 22)\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    ctx.timeout('2700'),
    ctx.post('The scheduled drift check found drift in prod'),
  ]);
});

test('it fails before the check and posts the failed alert not drift when a deploy prod run held the lock past the wait', async () => {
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

  await writeFile(ctx.lockStatusFile, '75\n');

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'run-host-drift-check: a release job run held the prod lock past the wait\nrun-host-drift-check: posted the failed alert\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    ctx.post('The scheduled drift check failed'),
  ]);
});

test('it fails before the check and posts when taking the lock failed', async () => {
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

  await writeFile(ctx.lockStatusFile, '1\n');

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'run-host-drift-check: taking the prod lock failed (exit 1)\nrun-host-drift-check: posted the failed alert\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    ctx.post('The scheduled drift check failed'),
  ]);
});

test('it fails before the check and posts when the run never took the lock', async () => {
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

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'run-host-drift-check: the run never took the prod lock\nrun-host-drift-check: posted the failed alert\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    ctx.post('The scheduled drift check failed'),
  ]);
});

test('it fails before the check and posts when a credential is missing', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.credentials,
    [
      'PULUMI_BACKEND_URL=s3://example-state?endpoint=state.example.test',
      'AWS_ACCESS_KEY_ID=example-key-id',
      'AWS_SECRET_ACCESS_KEY=example-secret',
      'PULUMI_CONFIG_PASSPHRASE=',
      'CLOUDFLARE_API_TOKEN=example-cloudflare-token',
      'TAILSCALE_OAUTH_CLIENT_ID=example-client-id',
      'TAILSCALE_OAUTH_CLIENT_SECRET=example-client-secret',
      'ALERT_WEBHOOK_URL=https://discord.example/api/webhooks/1/example-token',
      '',
    ].join('\n'),
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'run-host-drift-check: the credentials file has no PULUMI_CONFIG_PASSPHRASE TAILSCALE_TAILNET\nrun-host-drift-check: posted the failed alert\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    ctx.post('The scheduled drift check failed'),
  ]);
});

test('it fails before the check without printing the line when a line holds an unknown name', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.credentials,
    'ALERT_WEBHOOK_URL=https://discord.example/api/webhooks/1/example-token\nONIDEL_API_KEY=example-onidel-key\n',
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'run-host-drift-check: line 2 of the credentials file holds no known name\nrun-host-drift-check: posted the failed alert\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    ctx.post('The scheduled drift check failed'),
  ]);
});

test('it fails before the check and says the alert failed without a credentials file', async () => {
  const ctx = await setupTest();
  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-host-drift-check: no credentials file at ${ctx.credentials}\nalert-scheduled-drift: ALERT_WEBHOOK_URL is empty\nrun-host-drift-check: the alert failed (exit 1)\n`,
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it refuses to run without its invocation id', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({ invocationID: '' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'run-host-drift-check: set INVOCATION_ID\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it rejects an argument with its usage', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({ args: ['--dry-run'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: run-host-drift-check.ts\n',
  });

  expect(ctx.calls).toStrictEqual([]);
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
      'ALERT_WEBHOOK_URL=https://discord.example/api/webhooks/1/example-token',
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '0\n');

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'run-host-drift-check: no drift\n',
    stderr: '',
  });

  expect(ctx.calls[0]?.options.env?.['PULUMI_CONFIG_PASSPHRASE']).toBe('example-passphrase');
});

test('it posts a real alert as a program from the host s tree without node_modules', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));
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
      `ALERT_WEBHOOK_URL=${discord.url}/api/webhooks/1/example-token`,
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '0\n');

  createStubLoopbackCurl(ctx.stubDirectory);

  createStubBin(ctx.stubDirectory, 'pulumi', {
    answers: [
      {
        args: [],
        exitCode: 7,
        stdout: 'Resources:\n    ~ 1 to update\n    60 unchanged\n',
        stderr: 'error: no changes were expected for refresh but changes were proposed\n',
      },
    ],
    recordEnv: ['PULUMI_CONFIG_PASSPHRASE', 'ALERT_WEBHOOK_URL'],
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
      },
    },
  );

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }).toStrictEqual({
    exitCode: 7,
    stdout:
      'Resources:\n    ~ 1 to update\n    60 unchanged\nerror: no changes were expected for refresh but changes were proposed\n',
    stderr: 'run-host-drift-check: posted the drift alert\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({ name: call.name, env: call.env })),
  ).toStrictEqual([
    { name: 'pulumi', env: { PULUMI_CONFIG_PASSPHRASE: 'example-passphrase' } },
    { name: 'loopback-curl', env: {} },
  ]);

  expect(discord.requests).toStrictEqual([
    {
      method: 'POST',
      path: '/api/webhooks/1/example-token',
      headers: expect.toContainEntry(['content-type', 'application/json']),
      body: '{"content":"The scheduled drift check found drift in prod: on geoffcloud: journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=0a1b2c3d4e5f60718293a4b5c6d7e8f9"}',
    },
  ]);
});

test('it ends a check that hangs after its timeout, lets pulumi stop cleanly and posts the failed alert', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));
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
      `ALERT_WEBHOOK_URL=${discord.url}/api/webhooks/1/example-token`,
      '',
    ].join('\n'),
  );

  await writeFile(ctx.lockStatusFile, '0\n');

  createStubLoopbackCurl(ctx.stubDirectory);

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
        CHECK_TIMEOUT: '1',
      },
    },
  );

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }).toStrictEqual({
    exitCode: 124,
    stdout: 'Refreshing\nrefresh canceled\n',
    stderr: 'run-host-drift-check: posted the failed alert\n',
  });

  expect(discord.requests).toStrictEqual([
    {
      method: 'POST',
      path: '/api/webhooks/1/example-token',
      headers: expect.toContainEntry(['content-type', 'application/json']),
      body: '{"content":"The scheduled drift check failed: on geoffcloud: journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=0a1b2c3d4e5f60718293a4b5c6d7e8f9"}',
    },
  ]);
});
