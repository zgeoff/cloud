import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { startStubServer } from '@zgeoff/testing/server';
import { createStubLoopbackCurl } from './src/test-utils/create-stub-loopback-curl.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('run-host-drift-check-');
  const stubDirectory = join(temp.path, 'bin');
  const credentialsDirectory = join(temp.path, 'credentials');
  const check = join(import.meta.dir, 'check-scheduled-drift.sh');

  await mkdir(credentialsDirectory);

  createStubBin(stubDirectory, 'pulumi', { answers: [] });

  // the real curl, for a post to the case's own webhook on loopback only
  createStubLoopbackCurl(stubDirectory);

  // runs the command after the duration, as coreutils' timeout does within its limit
  createStubBin(stubDirectory, 'timeout', { script: '#!/bin/bash\nshift\nexec "$@"\n' });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'run-host-drift-check.sh'),
    commands: ['bash', 'dirname', 'cat', 'mktemp', 'rm', 'tee', 'grep', 'jq'],
    env: {
      CREDENTIALS_DIRECTORY: credentialsDirectory,
      INVOCATION_ID: '0a1b2c3d4e5f60718293a4b5c6d7e8f9',
      RUN_HOST: 'geoffcloud',
      LOCK_STATUS_FILE: join(temp.path, 'lock-status'),
    },
    credentials: join(credentialsDirectory, 'drift-check'),
    infra: join(import.meta.dir, '..', 'infra'),

    // the calls the script makes, and the post to the webhook
    timeout: (seconds: string) => ['timeout', seconds, 'bash', check, '--suppress-outputs'],
    pulumi: [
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
      '--suppress-outputs',
    ],
    curl: (url: string) => [
      'loopback-curl',
      '-fsS',
      '--config',
      `url = "${url}/api/webhooks/1/example-token"`,
      '-H',
      'Content-Type: application/json',
      '--data',
      '@-',
    ],
    post: (what: string) => ({
      method: 'POST',
      path: '/api/webhooks/1/example-token',
      headers: expect.toContainEntry(['content-type', 'application/json']),
      body: `{  "content": "${what}: on geoffcloud: journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=0a1b2c3d4e5f60718293a4b5c6d7e8f9"}`,
    }),
  };
}

test('it runs the check with every credential but the webhook and posts nothing when it finds no drift', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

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
      `ALERT_WEBHOOK_URL=${discord.url}/api/webhooks/1/example-token`,
      '',
    ].join('\n'),
  );

  await writeFile(ctx.env.LOCK_STATUS_FILE, '0\n');

  createStubBin(ctx.stubDirectory, 'pulumi', {
    answers: [{ args: [], stdout: 'Resources:\n    61 unchanged\n' }],
    recordEnv: [
      'PULUMI_BACKEND_URL',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_REGION',
      'PULUMI_CONFIG_PASSPHRASE',
      'CLOUDFLARE_API_TOKEN',
      'TAILSCALE_OAUTH_CLIENT_ID',
      'TAILSCALE_OAUTH_CLIENT_SECRET',
      'TAILSCALE_TAILNET',
      'ALERT_WEBHOOK_URL',
    ],
  });

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'Resources:\n    61 unchanged\nrun-host-drift-check: no drift\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
      env: call.env,
    })),
  ).toStrictEqual([
    { argv: ctx.timeout('2700'), cwd: ctx.tempDirectory, env: {} },
    {
      argv: ctx.pulumi,
      cwd: ctx.infra,
      env: {
        PULUMI_BACKEND_URL: 's3://example-state?endpoint=state.example.test',
        AWS_ACCESS_KEY_ID: 'example-key-id',
        AWS_SECRET_ACCESS_KEY: 'example-secret=with-equals',
        AWS_REGION: 'auto',
        PULUMI_CONFIG_PASSPHRASE: 'example passphrase',
        CLOUDFLARE_API_TOKEN: 'example-cloudflare-token',
        TAILSCALE_OAUTH_CLIENT_ID: 'example-client-id',
        TAILSCALE_OAUTH_CLIENT_SECRET: 'example-client-secret',
        TAILSCALE_TAILNET: 'example.test',
      },
    },
  ]);

  expect(discord.requests).toStrictEqual([]);
});

test('it posts that the check found drift and exits 7 when the refresh finds a change', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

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

  await writeFile(ctx.env.LOCK_STATUS_FILE, '0\n');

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

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 7,
    stdout:
      'Resources:\n    ~ 1 to update\n    60 unchanged\nerror: no changes were expected for refresh but changes were proposed\n',
    stderr: 'run-host-drift-check: posted the drift alert\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.timeout('2700'), ctx.pulumi, ctx.curl(discord.url)]);

  expect(discord.requests).toStrictEqual([
    ctx.post('The scheduled drift check found drift in prod'),
  ]);
});

test('it posts that the check failed and exits with the refresh s status when the refresh fails', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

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

  await writeFile(ctx.env.LOCK_STATUS_FILE, '0\n');

  createStubBin(ctx.stubDirectory, 'pulumi', {
    answers: [
      {
        args: [],
        exitCode: 255,
        stderr:
          'error: failed to load checkpoint: blob (key ".pulumi/stacks/geoff-cloud/prod.json") (code=Unknown): AccessDenied\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout:
      'error: failed to load checkpoint: blob (key ".pulumi/stacks/geoff-cloud/prod.json") (code=Unknown): AccessDenied\n',
    stderr: 'run-host-drift-check: posted the failed alert\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.timeout('2700'), ctx.pulumi, ctx.curl(discord.url)]);

  expect(discord.requests).toStrictEqual([ctx.post('The scheduled drift check failed')]);
});

test('it posts that the check failed when a provider plugin cannot start', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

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

  await writeFile(ctx.env.LOCK_STATUS_FILE, '0\n');

  createStubBin(ctx.stubDirectory, 'pulumi', {
    answers: [
      {
        args: [],
        exitCode: 255,
        stderr:
          'error: could not load provider for resource urn:pulumi:prod::geoff-cloud::example:index:Thing::example: failed to load plugin /var/lib/example/plugins/resource-example-v1.2.3/pulumi-resource-example: fork/exec /var/lib/example/plugins/resource-example-v1.2.3/pulumi-resource-example: permission denied\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout:
      'error: could not load provider for resource urn:pulumi:prod::geoff-cloud::example:index:Thing::example: failed to load plugin /var/lib/example/plugins/resource-example-v1.2.3/pulumi-resource-example: fork/exec /var/lib/example/plugins/resource-example-v1.2.3/pulumi-resource-example: permission denied\n',
    stderr: 'run-host-drift-check: posted the failed alert\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.timeout('2700'), ctx.pulumi, ctx.curl(discord.url)]);

  expect(discord.requests).toStrictEqual([ctx.post('The scheduled drift check failed')]);
});

test('it posts that the run failed when a step without its own alert fails', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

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

  await writeFile(ctx.env.LOCK_STATUS_FILE, '0\n');

  // a TMPDIR that does not exist, so the outcome file's mktemp fails
  const wrapper = join(ctx.tempDirectory, 'run.sh');
  const missing = join(ctx.tempDirectory, 'missing');

  await writeFile(wrapper, 'export TMPDIR="$1"\nexec bash "$2"\n');

  const result = await runBashScript({
    ...ctx,
    script: wrapper,
    args: [missing, ctx.script],
    env: ctx.env,
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',

    // mktemp escapes a quote in the path it names
    stderr: `mktemp: failed to create file via template '${missing.replaceAll("'", String.raw`\'`)}/tmp.XXXXXXXXXX': No such file or directory\nrun-host-drift-check: the run failed (exit 1)\nrun-host-drift-check: posted the failed alert\n`,
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.curl(discord.url)]);

  expect(discord.requests).toStrictEqual([ctx.post('The scheduled drift check failed')]);
});

test('it posts that the check failed and exits 124 when the check runs out of time', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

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

  await writeFile(ctx.env.LOCK_STATUS_FILE, '0\n');

  // coreutils' timeout exits 124 when its TERM ends the command; timeout --help
  createStubBin(ctx.stubDirectory, 'timeout', { answers: [{ args: [], exitCode: 124 }] });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { ...ctx.env, CHECK_TIMEOUT: '60' },
  });

  expect(result).toStrictEqual({
    exitCode: 124,
    stdout: '',
    stderr: 'run-host-drift-check: posted the failed alert\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.timeout('60'), ctx.curl(discord.url)]);

  expect(discord.requests).toStrictEqual([ctx.post('The scheduled drift check failed')]);
});

test('it keeps the check s status and says so when the alert fails', async () => {
  const ctx = await setupTest();

  // Discord's error body, after discord.com/developers/docs/reference#error-messages
  const discord = startStubServer(() =>
    Response.json({ message: '404: stub-discord-webhook', code: 0 }, { status: 404 }),
  );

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

  await writeFile(ctx.env.LOCK_STATUS_FILE, '0\n');

  createStubBin(ctx.stubDirectory, 'pulumi', {
    answers: [{ args: [], exitCode: 7, stdout: 'Resources:\n    ~ 1 to update\n' }],
  });

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 7,
    stdout: 'Resources:\n    ~ 1 to update\n',
    stderr:
      'curl: (22) The requested URL returned error: 404\nrun-host-drift-check: the alert failed (exit 22)\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.timeout('2700'), ctx.pulumi, ctx.curl(discord.url)]);

  expect(discord.requests).toStrictEqual([
    ctx.post('The scheduled drift check found drift in prod'),
  ]);
});

test('it fails before the check and posts the failed alert not drift when a deploy prod run held the lock past the wait', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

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

  await writeFile(ctx.env.LOCK_STATUS_FILE, '75\n');

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'run-host-drift-check: a release job run held the prod lock past the wait\nrun-host-drift-check: posted the failed alert\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.curl(discord.url)]);

  expect(discord.requests).toStrictEqual([ctx.post('The scheduled drift check failed')]);
});

test('it fails before the check and posts when taking the lock failed', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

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

  await writeFile(ctx.env.LOCK_STATUS_FILE, '1\n');

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'run-host-drift-check: taking the prod lock failed (exit 1)\nrun-host-drift-check: posted the failed alert\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.curl(discord.url)]);

  expect(discord.requests).toStrictEqual([ctx.post('The scheduled drift check failed')]);
});

test('it fails before the check and posts when the run never took the lock', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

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

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'run-host-drift-check: the run never took the prod lock\nrun-host-drift-check: posted the failed alert\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.curl(discord.url)]);

  expect(discord.requests).toStrictEqual([ctx.post('The scheduled drift check failed')]);
});

test('it fails before the check and posts when a credential is missing', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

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
      `ALERT_WEBHOOK_URL=${discord.url}/api/webhooks/1/example-token`,
      '',
    ].join('\n'),
  );

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'run-host-drift-check: the credentials file has no PULUMI_CONFIG_PASSPHRASE TAILSCALE_TAILNET\nrun-host-drift-check: posted the failed alert\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.curl(discord.url)]);

  expect(discord.requests).toStrictEqual([ctx.post('The scheduled drift check failed')]);
});

test('it fails before the check without printing the line when a line holds an unknown name', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

  await writeFile(
    ctx.credentials,
    `ALERT_WEBHOOK_URL=${discord.url}/api/webhooks/1/example-token\nONIDEL_API_KEY=example-onidel-key\n`,
  );

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'run-host-drift-check: line 2 of the credentials file holds no known name\nrun-host-drift-check: posted the failed alert\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.curl(discord.url)]);

  expect(discord.requests).toStrictEqual([ctx.post('The scheduled drift check failed')]);
});

test('it fails before the check and says the alert failed without a credentials file', async () => {
  const ctx = await setupTest();

  const discord = startStubServer(() => new Response(null, { status: 204 }));

  const result = await runBashScript({ ...ctx, args: [], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `run-host-drift-check: no credentials file at ${ctx.credentials}\nalert-scheduled-drift: ALERT_WEBHOOK_URL is empty\nrun-host-drift-check: the alert failed (exit 1)\n`,
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
  expect(discord.requests).toStrictEqual([]);
});

test('it refuses to run without its invocation id', async () => {
  const ctx = await setupTest();

  const { INVOCATION_ID: _, ...env } = ctx.env;

  const result = await runBashScript({ ...ctx, args: [], env });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'run-host-drift-check: set INVOCATION_ID\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it rejects an argument with its usage', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['--dry-run'], env: ctx.env });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: run-host-drift-check.sh\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
