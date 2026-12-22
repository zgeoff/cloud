import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubWebhookCurl } from './src/test-utils/create-stub-webhook-curl.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

function setupTest() {
  const temp = createTempDir('alert-prod-apply-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'alert-prod-apply.sh'),
    commands: ['sed', 'jq'],
    envFile: join(temp.path, '.env'),

    // the calls the script makes
    opRead: ['op', 'read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
    post: (url: string) => [
      'webhook-curl',
      '-fsS',
      '--config',
      `url = "${url}"`,
      '-H',
      'Content-Type: application/json',
      '--data',
      '@-',
    ],
  };
}

test('it posts that the apply failed when the apply job never gave an outcome', async () => {
  const ctx = setupTest();

  await writeFile(
    ctx.envFile,
    '# alerts\nALERT_WEBHOOK_URL=op://cloud-deploy/alert-webhook/credential\n',
  );

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/1/secret',
      },
    ],
  });

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub',
      OUTCOME: '',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '::add-mask::https://discord.example/api/webhooks/1/secret\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    { argv: ctx.opRead, stdin: '' },
    {
      argv: ctx.post('https://discord.example/api/webhooks/1/secret'),
      stdin:
        '{\n  "content": "The prod apply failed: https://github.com/zgeoff/cloud/actions/runs/7"\n}\n',
    },
  ]);
});

test('it posts that the apply is held when the run ended held', async () => {
  const ctx = setupTest();

  await writeFile(ctx.envFile, 'ALERT_WEBHOOK_URL=op://cloud-deploy/alert-webhook/credential\n');

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/1/secret',
      },
    ],
  });

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub',
      OUTCOME: 'held',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '::add-mask::https://discord.example/api/webhooks/1/secret\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    { argv: ctx.opRead, stdin: '' },
    {
      argv: ctx.post('https://discord.example/api/webhooks/1/secret'),
      stdin:
        '{\n  "content": "The prod apply is held for a manual apply: https://github.com/zgeoff/cloud/actions/runs/7"\n}\n',
    },
  ]);
});

test('it posts that the apply failed when the apply itself failed', async () => {
  const ctx = setupTest();

  await writeFile(ctx.envFile, 'ALERT_WEBHOOK_URL=op://cloud-deploy/alert-webhook/credential\n');

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/1/secret',
      },
    ],
  });

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub',
      OUTCOME: 'apply',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '::add-mask::https://discord.example/api/webhooks/1/secret\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    { argv: ctx.opRead, stdin: '' },
    {
      argv: ctx.post('https://discord.example/api/webhooks/1/secret'),
      stdin:
        '{\n  "content": "The prod apply failed: https://github.com/zgeoff/cloud/actions/runs/7"\n}\n',
    },
  ]);
});

test('it posts that a check of nixie failed when the check job failed after the apply', async () => {
  const ctx = setupTest();

  await writeFile(ctx.envFile, 'ALERT_WEBHOOK_URL=op://cloud-deploy/alert-webhook/credential\n');

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/1/secret',
      },
    ],
  });

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub',
      OUTCOME: 'apply',
      CHECK_RESULT: 'failure',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '::add-mask::https://discord.example/api/webhooks/1/secret\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    { argv: ctx.opRead, stdin: '' },
    {
      argv: ctx.post('https://discord.example/api/webhooks/1/secret'),
      stdin:
        '{\n  "content": "The prod apply passed, but a check of nixie after it failed: https://github.com/zgeoff/cloud/actions/runs/7"\n}\n',
    },
  ]);
});

test('it posts that the host switch is held when the switch job held', async () => {
  const ctx = setupTest();

  await writeFile(ctx.envFile, 'ALERT_WEBHOOK_URL=op://cloud-deploy/alert-webhook/credential\n');

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/1/secret',
      },
    ],
  });

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub',
      ALERT_KIND: 'host-switch',
      OUTCOME: 'held',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '::add-mask::https://discord.example/api/webhooks/1/secret\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    { argv: ctx.opRead, stdin: '' },
    {
      argv: ctx.post('https://discord.example/api/webhooks/1/secret'),
      stdin:
        '{\n  "content": "The host switch is held for a manual switch: https://github.com/zgeoff/cloud/actions/runs/7"\n}\n',
    },
  ]);
});

test('it posts that the host switch failed when the switch job failed', async () => {
  const ctx = setupTest();

  await writeFile(ctx.envFile, 'ALERT_WEBHOOK_URL=op://cloud-deploy/alert-webhook/credential\n');

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/1/secret',
      },
    ],
  });

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub',
      ALERT_KIND: 'host-switch',
      OUTCOME: 'failed',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '::add-mask::https://discord.example/api/webhooks/1/secret\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    { argv: ctx.opRead, stdin: '' },
    {
      argv: ctx.post('https://discord.example/api/webhooks/1/secret'),
      stdin:
        '{\n  "content": "The host switch failed: https://github.com/zgeoff/cloud/actions/runs/7"\n}\n',
    },
  ]);
});

test('it posts to the webhook in DISCORD_WEBHOOK_URL with no env file, no op and no output', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });
  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: {
      DISCORD_WEBHOOK_URL: 'https://discord.example/api/webhooks/2/secret',
      ALERT_KIND: 'host-switch',
      OUTCOME: 'held',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    {
      argv: ctx.post('https://discord.example/api/webhooks/2/secret'),
      stdin:
        '{\n  "content": "The host switch is held for a manual switch: https://github.com/zgeoff/cloud/actions/runs/7"\n}\n',
    },
  ]);
});

test('it fails and posts nothing when DISCORD_WEBHOOK_URL is empty and no env file is given', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });
  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: {
      DISCORD_WEBHOOK_URL: '',
      ALERT_KIND: 'host-switch',
      OUTCOME: 'held',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "alert-prod-apply: DISCORD_WEBHOOK_URL is empty; set the DISCORD_WEBHOOK_URL secret of the job's environment (host-switch for the switch-host job) to the alert webhook\n",
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it posts that the apply is held until the host is switched when the host is behind', async () => {
  const ctx = setupTest();

  await writeFile(ctx.envFile, 'ALERT_WEBHOOK_URL=op://cloud-deploy/alert-webhook/credential\n');

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/1/secret',
      },
    ],
  });

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub',
      ALERT_KIND: 'host-behind',
      OUTCOME: 'held',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '::add-mask::https://discord.example/api/webhooks/1/secret\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    { argv: ctx.opRead, stdin: '' },
    {
      argv: ctx.post('https://discord.example/api/webhooks/1/secret'),
      stdin:
        '{\n  "content": "The prod apply is held until the host is switched: https://github.com/zgeoff/cloud/actions/runs/7"\n}\n',
    },
  ]);
});

test('it fails with curls status when the webhook refuses the post', async () => {
  const ctx = setupTest();

  await writeFile(ctx.envFile, 'ALERT_WEBHOOK_URL=op://cloud-deploy/alert-webhook/credential\n');

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        stdout: 'https://discord.example/api/webhooks/1/secret',
      },
    ],
  });

  createStubWebhookCurl(ctx.stubDirectory, { errorStatus: 404 });

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub',
      OUTCOME: '',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 22,
    stdout: '::add-mask::https://discord.example/api/webhooks/1/secret\n',
    stderr: 'curl: (22) The requested URL returned error: 404\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    { argv: ctx.opRead, stdin: '' },
    {
      argv: ctx.post('https://discord.example/api/webhooks/1/secret'),
      stdin:
        '{\n  "content": "The prod apply failed: https://github.com/zgeoff/cloud/actions/runs/7"\n}\n',
    },
  ]);
});

test('it fails with ops status and posts nothing when the reference does not resolve', async () => {
  const ctx = setupTest();

  await writeFile(ctx.envFile, 'ALERT_WEBHOOK_URL=op://cloud-deploy/alert-webhook/credential\n');

  // op's text for an item that is not in the vault, as shell/print-op-error.sh records it
  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/alert-webhook/credential'],
        exitCode: 1,
        stderr:
          '[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud-deploy/alert-webhook/credential: could not get item cloud-deploy/alert-webhook: "alert-webhook" isn\'t an item in the "cloud-deploy" vault.\n',
      },
    ],
  });

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub',
      OUTCOME: '',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud-deploy/alert-webhook/credential: could not get item cloud-deploy/alert-webhook: "alert-webhook" isn\'t an item in the "cloud-deploy" vault.\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([{ argv: ctx.opRead, stdin: '' }]);
});

test('it fails before op runs when the env file sets no webhook', async () => {
  const ctx = setupTest();

  await writeFile(ctx.envFile, 'OTHER=op://cloud-deploy/other/credential\n');

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });
  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub',
      OUTCOME: '',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `alert-prod-apply: ${ctx.envFile} sets no ALERT_WEBHOOK_URL\n`,
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it fails before op runs and names the token when the token is empty', async () => {
  const ctx = setupTest();

  await writeFile(ctx.envFile, 'ALERT_WEBHOOK_URL=op://cloud-deploy/alert-webhook/credential\n');

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });
  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: '',
      OUTCOME: '',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "alert-prod-apply: OP_SERVICE_ACCOUNT_TOKEN is empty; set the prod environment's secret to the deploy account's token\n",
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it fails before op runs without the run url', async () => {
  const ctx = setupTest();

  await writeFile(ctx.envFile, 'ALERT_WEBHOOK_URL=op://cloud-deploy/alert-webhook/credential\n');

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });
  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile],
    env: { OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub', OUTCOME: '' },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `${ctx.script}: line 31: RUN_URL: parameter null or not set\n`,
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it rejects an extra argument with its usage', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });
  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [ctx.envFile, 'extra'],
    env: {
      OP_SERVICE_ACCOUNT_TOKEN: 'ops_stub',
      OUTCOME: '',
      RUN_URL: 'https://github.com/zgeoff/cloud/actions/runs/7',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: alert-prod-apply.sh <env file>, or DISCORD_WEBHOOK_URL=<webhook> alert-prod-apply.sh\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
