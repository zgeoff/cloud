import { expect, mock, test } from 'bun:test';
import { alertScheduledDrift } from './alert-scheduled-drift.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';

function setupTest(answer: StubAnswer = {}) {
  const runRef =
    'journalctl -u drift-check.service _SYSTEMD_INVOCATION_ID=5f3a9c0e7b2d4e61a8c9f0b1d2e3a4b5';

  const runner = buildStubStreamedRunner(() => answer);

  return {
    calls: runner.calls,
    run: async (
      given: Readonly<{
        args?: readonly string[];
        outcome: string;
        runRef?: string;
        webhookURL?: string;
      }>,
    ) => {
      const printErr = mock<(text: string) => void>();

      const exitCode = await alertScheduledDrift({
        args: [],
        run: runner.run,
        runRef,
        webhookURL: 'https://discord.example/api/webhooks/1/secret',
        printErr,
        ...given,
      });

      return { exitCode, stderr: printErr.mock.calls.flat().join('') };
    },

    // the post the script makes, with the webhook on stdin alone
    post: (what: string) => ({
      argv: [
        'curl',
        '-fsS',
        '--config',
        '-',
        '-H',
        'Content-Type: application/json',
        '--data',
        `{"content":"${what}: ${runRef}"}`,
      ],
      stdin: 'url = "https://discord.example/api/webhooks/1/secret"\n',
      options: {},
    }),
  };
}

test('it posts that the check found drift when the check ended with drift', async () => {
  const ctx = setupTest();

  const result = await ctx.run({ outcome: 'drift' });

  expect(result).toStrictEqual({ exitCode: 0, stderr: '' });
  expect(ctx.calls).toStrictEqual([ctx.post('The scheduled drift check found drift in prod')]);
});

test('it posts that the check failed when the refresh failed', async () => {
  const ctx = setupTest();

  const result = await ctx.run({ outcome: 'failed' });

  expect(result).toStrictEqual({ exitCode: 0, stderr: '' });
  expect(ctx.calls).toStrictEqual([ctx.post('The scheduled drift check failed')]);
});

test('it posts that the check failed when the run never reached the check', async () => {
  const ctx = setupTest();

  const result = await ctx.run({ outcome: '' });

  expect(result).toStrictEqual({ exitCode: 0, stderr: '' });
  expect(ctx.calls).toStrictEqual([ctx.post('The scheduled drift check failed')]);
});

test('it fails with curls status when the webhook refuses the post', async () => {
  // curl -fsS on an HTTP error answer, after curl.se/docs/manpage.html (read 2026-10-14)
  const ctx = setupTest({
    exitCode: 22,
    stderr: 'curl: (22) The requested URL returned error: 404\n',
  });

  const result = await ctx.run({ outcome: 'drift' });

  expect(result).toStrictEqual({
    exitCode: 22,
    stderr: 'curl: (22) The requested URL returned error: 404\n',
  });

  expect(ctx.calls).toStrictEqual([ctx.post('The scheduled drift check found drift in prod')]);
});

test('it fails before curl runs when the webhook is empty', async () => {
  const ctx = setupTest();

  const result = await ctx.run({ outcome: 'drift', webhookURL: '' });

  expect(result).toStrictEqual({
    exitCode: 1,
    stderr: 'alert-scheduled-drift: ALERT_WEBHOOK_URL is empty\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it fails before curl runs without the run reference', async () => {
  const ctx = setupTest();

  const result = await ctx.run({ outcome: 'drift', runRef: '' });

  expect(result).toStrictEqual({
    exitCode: 1,
    stderr: 'alert-scheduled-drift: RUN_REF is empty\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it rejects an argument with its usage', async () => {
  const ctx = setupTest();

  const result = await ctx.run({ args: ['.env'], outcome: 'drift' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stderr: 'usage: alert-scheduled-drift.ts\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});
