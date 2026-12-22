import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubWebhookCurl } from './create-stub-webhook-curl.ts';
import { runBashScript } from './run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('create-stub-webhook-curl-');
  const script = join(temp.path, 'run.sh');

  await writeFile(
    script,
    `echo '{}' | curl -fsS --config <(echo 'url = "https://x"') -H 'Content-Type: application/json' --data @-\n`,
  );

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script,
    args: [],
    commands: [],
    env: {},
  };
}

test('it records the config text and the body of a post it takes', async () => {
  const ctx = await setupTest();

  const curl = createStubWebhookCurl(ctx.stubDirectory);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(curl.readCalls().map((call) => ({ argv: call.argv, stdin: call.stdin }))).toStrictEqual([
    {
      argv: [
        '-fsS',
        '--config',
        'url = "https://x"',
        '-H',
        'Content-Type: application/json',
        '--data',
        '@-',
      ],
      stdin: '{}\n',
    },
  ]);
});

test('it fails as curl does for an http error answer', async () => {
  const ctx = await setupTest();

  createStubWebhookCurl(ctx.stubDirectory, { errorStatus: 404 });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 22,
    stdout: '',
    stderr: 'curl: (22) The requested URL returned error: 404\n',
  });
});

test('it refuses a call that no alert script makes, and logs it', async () => {
  const ctx = await setupTest();

  const curl = createStubWebhookCurl(ctx.stubDirectory);

  await writeFile(ctx.script, 'curl --cloud-review-invalid-option\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: webhook-curl refused --cloud-review-invalid-option\n',
  });

  expect(curl.readCalls().map((call) => call.argv)).toStrictEqual([
    ['refused', '--cloud-review-invalid-option'],
  ]);
});

test('it refuses a call whose arguments join to the same text but split elsewhere', async () => {
  const ctx = await setupTest();

  createStubWebhookCurl(ctx.stubDirectory);

  await writeFile(
    ctx.script,
    `curl -fsS --config <(echo 'url = "https://x"') '-H Content-Type:' application/json --data @-\n`,
  );

  const result = await runBashScript(ctx);

  expect(result).toHaveProperty('exitCode', 97);
});
