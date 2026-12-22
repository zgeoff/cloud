import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubWebhookCurl } from './src/test-utils/create-stub-webhook-curl.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

function setupTest() {
  const temp = createTempDir('alert-scheduled-drift-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'alert-scheduled-drift.sh'),
    commands: ['jq'],

    // the post the script makes
    post: [
      'webhook-curl',
      '-fsS',
      '--config',
      'url = "https://discord.example/api/webhooks/1/secret"',
      '-H',
      'Content-Type: application/json',
      '--data',
      '@-',
    ],
  };
}

test('it posts that the check found drift when the check ended with drift', async () => {
  const ctx = setupTest();

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: {
      OUTCOME: 'drift',
      RUN_REF:
        'journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=5f3a9c0e7b2d4e61a8c9f0b1d2e3a4b5',
      ALERT_WEBHOOK_URL: 'https://discord.example/api/webhooks/1/secret',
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
      argv: ctx.post,
      stdin:
        '{\n  "content": "The scheduled drift check found drift in prod: journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=5f3a9c0e7b2d4e61a8c9f0b1d2e3a4b5"\n}\n',
    },
  ]);
});

test('it posts that the check failed when the refresh failed', async () => {
  const ctx = setupTest();

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: {
      OUTCOME: 'failed',
      RUN_REF:
        'journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=5f3a9c0e7b2d4e61a8c9f0b1d2e3a4b5',
      ALERT_WEBHOOK_URL: 'https://discord.example/api/webhooks/1/secret',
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
      argv: ctx.post,
      stdin:
        '{\n  "content": "The scheduled drift check failed: journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=5f3a9c0e7b2d4e61a8c9f0b1d2e3a4b5"\n}\n',
    },
  ]);
});

test('it posts that the check failed when the run never reached the check', async () => {
  const ctx = setupTest();

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: {
      OUTCOME: '',
      RUN_REF:
        'journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=5f3a9c0e7b2d4e61a8c9f0b1d2e3a4b5',
      ALERT_WEBHOOK_URL: 'https://discord.example/api/webhooks/1/secret',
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
      argv: ctx.post,
      stdin:
        '{\n  "content": "The scheduled drift check failed: journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=5f3a9c0e7b2d4e61a8c9f0b1d2e3a4b5"\n}\n',
    },
  ]);
});

test('it fails with curls status when the webhook refuses the post', async () => {
  const ctx = setupTest();

  createStubWebhookCurl(ctx.stubDirectory, { errorStatus: 404 });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: {
      OUTCOME: 'drift',
      RUN_REF:
        'journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=5f3a9c0e7b2d4e61a8c9f0b1d2e3a4b5',
      ALERT_WEBHOOK_URL: 'https://discord.example/api/webhooks/1/secret',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 22,
    stdout: '',
    stderr: 'curl: (22) The requested URL returned error: 404\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    {
      argv: ctx.post,
      stdin:
        '{\n  "content": "The scheduled drift check found drift in prod: journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=5f3a9c0e7b2d4e61a8c9f0b1d2e3a4b5"\n}\n',
    },
  ]);
});

test('it fails before curl runs when the webhook is empty', async () => {
  const ctx = setupTest();

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: {
      OUTCOME: 'drift',
      RUN_REF:
        'journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=5f3a9c0e7b2d4e61a8c9f0b1d2e3a4b5',
      ALERT_WEBHOOK_URL: '',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'alert-scheduled-drift: ALERT_WEBHOOK_URL is empty\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it fails before curl runs without the run reference', async () => {
  const ctx = setupTest();

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { OUTCOME: 'drift', ALERT_WEBHOOK_URL: 'https://discord.example/api/webhooks/1/secret' },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'alert-scheduled-drift: RUN_REF is empty\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it rejects an argument with its usage', async () => {
  const ctx = setupTest();

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: ['.env'],
    env: {
      OUTCOME: 'drift',
      RUN_REF:
        'journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=5f3a9c0e7b2d4e61a8c9f0b1d2e3a4b5',
      ALERT_WEBHOOK_URL: 'https://discord.example/api/webhooks/1/secret',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: alert-scheduled-drift.sh\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
