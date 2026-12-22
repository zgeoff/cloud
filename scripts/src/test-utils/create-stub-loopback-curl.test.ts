import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { startStubServer } from '@zgeoff/testing/server';
import { createStubLoopbackCurl } from './create-stub-loopback-curl.ts';

function setupTest() {
  const temp = createTempDir('create-stub-loopback-curl-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(temp.path, 'run.sh'),
    args: [],
    commands: [],
    env: {},
  };
}

test('it posts to a webhook on loopback and records the config text', async () => {
  const ctx = setupTest();
  const webhook = startStubServer(() => new Response(null, { status: 204 }));
  const curl = createStubLoopbackCurl(ctx.stubDirectory);

  await writeFile(
    ctx.script,
    `echo 'url = "${webhook.url}/hook"' | curl -fsS --config - -H 'Content-Type: application/json' --data '{}'\n`,
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(curl.readCalls().map((call) => call.argv)).toStrictEqual([
    [
      '-fsS',
      '--config',
      `url = "${webhook.url}/hook"`,
      '-H',
      'Content-Type: application/json',
      '--data',
      '{}',
    ],
  ]);

  expect(webhook.requests.map((request) => [request.path, request.body])).toStrictEqual([
    ['/hook', '{}'],
  ]);
});

// .invalid never resolves (RFC 2606), so a stand-in that let these through would reach no host
test.each(['https://example.invalid/hook', 'http://127.0.0.1:80@example.invalid/hook'])(
  'it refuses and records a post to %s',
  async (url) => {
    const ctx = setupTest();
    const curl = createStubLoopbackCurl(ctx.stubDirectory);

    await writeFile(
      ctx.script,
      `echo 'url = "${url}"' | curl -fsS --config - -H 'Content-Type: application/json' --data '{}'\n`,
    );

    const result = await runBashScript(ctx);

    expect(result).toStrictEqual({
      exitCode: 97,
      stdout: '',
      stderr: `unexpected: curl -fsS --config url = "${url}" -H Content-Type: application/json --data {}\n`,
    });

    expect(curl.readCalls().map((call) => call.argv)).toStrictEqual([
      [
        '-fsS',
        '--config',
        `url = "${url}"`,
        '-H',
        'Content-Type: application/json',
        '--data',
        '{}',
      ],
    ]);
  },
);

test('it refuses and records a call that names a URL on its command line', async () => {
  const ctx = setupTest();
  const curl = createStubLoopbackCurl(ctx.stubDirectory);

  await writeFile(ctx.script, 'curl https://example.invalid/hook\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: curl https://example.invalid/hook\n',
  });

  expect(curl.readCalls().map((call) => call.argv)).toStrictEqual([
    ['https://example.invalid/hook'],
  ]);
});

test('it refuses a call whose arguments join to the same text but split elsewhere', async () => {
  const ctx = setupTest();

  createStubLoopbackCurl(ctx.stubDirectory);

  // real curl would read application/json as a second URL
  await writeFile(
    ctx.script,
    `echo 'url = "http://127.0.0.1:1/hook"' | curl -fsS --config - '-H Content-Type:' application/json --data '{}'\n`,
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr:
      'unexpected: curl -fsS --config url = "http://127.0.0.1:1/hook" -H Content-Type: application/json --data {}\n',
  });
});
