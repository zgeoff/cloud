import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubWebhookCurl } from '../../scripts/src/test-utils/create-stub-webhook-curl.ts';
import { runBashScript } from '../../scripts/src/test-utils/run-bash-script.ts';

// The credentials folder systemd makes, with the credential "alert", and the state folder.
async function setupTest() {
  const temp = createTempDir('switch-alert-');
  const credentials = join(temp.path, 'credentials');
  const state = join(temp.path, 'state');

  await mkdir(credentials);
  await mkdir(state);

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'switch-alert.sh'),
    args: [],
    commands: ['cut', 'jq', 'sed', 'tail'],
    env: { CREDENTIALS_DIRECTORY: credentials, STATE_DIR: state, HOST_NAME: 'geoffcloud' },
    credential: (text: string) => writeFile(join(credentials, 'alert'), text),
    switches: join(state, 'switches'),
  };
}

test('it posts that the activation failed with the last commit the host recorded', async () => {
  const ctx = await setupTest();

  await ctx.credential(
    '# alerts\nALERT_WEBHOOK_URL=https://discord.example/api/webhooks/1/secret\n',
  );

  await writeFile(ctx.switches, 'aaaa /nix/store/old\nbbbb /nix/store/new\n');

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    {
      name: 'webhook-curl',
      argv: [
        '-fsS',
        '--config',
        'url = "https://discord.example/api/webhooks/1/secret"',
        '-H',
        'Content-Type: application/json',
        '--data',
        '@-',
      ],
      stdin: [
        '{',
        '  "content": "The host switch\'s activation failed on geoffcloud (last commit recorded: bbbb). Read journalctl -u switch-geoffcloud -b, then follow docs/runbooks/host-switches.md#recover-a-failed-switch."',
        '}',
        '',
      ].join('\n'),
    },
  ]);
});

test('it posts with no commit when the host recorded none', async () => {
  const ctx = await setupTest();

  await ctx.credential(
    '# alerts\nALERT_WEBHOOK_URL=https://discord.example/api/webhooks/1/secret\n',
  );

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    {
      name: 'webhook-curl',
      argv: [
        '-fsS',
        '--config',
        'url = "https://discord.example/api/webhooks/1/secret"',
        '-H',
        'Content-Type: application/json',
        '--data',
        '@-',
      ],
      stdin: [
        '{',
        '  "content": "The host switch\'s activation failed on geoffcloud (last commit recorded: none). Read journalctl -u switch-geoffcloud -b, then follow docs/runbooks/host-switches.md#recover-a-failed-switch."',
        '}',
        '',
      ].join('\n'),
    },
  ]);
});

test("it fails with curl's status when the webhook refuses the post", async () => {
  const ctx = await setupTest();

  await ctx.credential('ALERT_WEBHOOK_URL=https://discord.example/api/webhooks/1/secret\n');

  await writeFile(ctx.switches, 'aaaa /nix/store/old\n');

  createStubWebhookCurl(ctx.stubDirectory, { errorStatus: 404 });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 22,
    stdout: '',
    stderr: 'curl: (22) The requested URL returned error: 404\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    {
      name: 'webhook-curl',
      argv: [
        '-fsS',
        '--config',
        'url = "https://discord.example/api/webhooks/1/secret"',
        '-H',
        'Content-Type: application/json',
        '--data',
        '@-',
      ],
      stdin: [
        '{',
        '  "content": "The host switch\'s activation failed on geoffcloud (last commit recorded: aaaa). Read journalctl -u switch-geoffcloud -b, then follow docs/runbooks/host-switches.md#recover-a-failed-switch."',
        '}',
        '',
      ].join('\n'),
    },
  ]);
});

test('it fails before curl runs when the credentials hold no webhook', async () => {
  const ctx = await setupTest();

  await ctx.credential('# no webhook\n');

  createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'switch-alert: the credentials file holds no ALERT_WEBHOOK_URL\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
