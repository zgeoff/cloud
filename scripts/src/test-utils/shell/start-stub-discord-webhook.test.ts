import { expect, test } from 'bun:test';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from '../run-bash-script.ts';

// Starts the stand-in, which runs until the test ends. Its output goes to a file, because it would
// hold the start script's pipes open. python3 is the system's: a version manager's shim needs the
// caller's home.
async function setupTest() {
  const temp = createTempDir('start-stub-discord-webhook-');
  const stubDirectory = join(temp.path, 'bin');
  const directory = join(temp.path, 'discord');
  const startScript = join(temp.path, 'start.sh');
  const curlScript = join(temp.path, 'curl.sh');

  await mkdir(stubDirectory);

  await writeFile(
    join(stubDirectory, 'python3'),
    '#!/bin/bash\nPATH=/usr/bin:/bin exec python3 "$@"\n',
    { mode: 0o755 },
  );

  await writeFile(
    startScript,
    'source "$1"\nstart_stub_discord_webhook "$2" > log 2>&1 || { cat log >&2; exit 1; }\n',
  );

  await writeFile(
    curlScript,
    'url="http://127.0.0.1:$(cat discord/port)$1"\nshift\ncurl -q -sS --max-time 4 -w "\\n%{http_code}" "$@" "$url"\n',
  );

  const started = await runBashScript({
    script: startScript,
    args: [join(import.meta.dir, 'start-stub-discord-webhook.sh'), directory],
    stubDirectory,
    tempDirectory: temp.path,
    commands: ['cat', 'dirname', 'mkdir', 'sleep'],
    env: {},
  });

  expect(started).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  return {
    directory,

    // Real curl, which prints the answer's body, then its status on a line of its own. Each call
    // links its commands into a folder of its own, so calls that run together share none.
    runCurl: (path: string, ...args: readonly string[]) =>
      runBashScript({
        script: curlScript,
        args: [path, ...args],
        stubDirectory: createTempDir('curl-bin-').path,
        tempDirectory: temp.path,
        commands: ['cat', 'curl'],
        env: {},
      }),
    readRecord: (name: string) => Bun.file(join(directory, name)).text(),
  };
}

test('it takes a json post with 204 and records its path and body', async () => {
  const ctx = await setupTest();

  const first = await ctx.runCurl(
    '/api/webhooks/123/token-a',
    '-H',
    'Content-Type: application/json',
    '--data',
    '{"content":"first"}',
  );

  const second = await ctx.runCurl(
    '/api/webhooks/123/token-a',
    '-H',
    'Content-Type: application/json',
    '--data',
    '{"content":"second"}',
  );

  const requests = await ctx.readRecord('requests');
  const firstBody = await ctx.readRecord('bodies/1.json');
  const secondBody = await ctx.readRecord('bodies/2.json');
  const records = await readdir(ctx.directory);

  expect(first).toStrictEqual({ exitCode: 0, stdout: '\n204', stderr: '' });
  expect(second).toStrictEqual({ exitCode: 0, stdout: '\n204', stderr: '' });
  expect(requests).toBe('POST /api/webhooks/123/token-a\nPOST /api/webhooks/123/token-a\n');
  expect(firstBody).toBe('{"content":"first"}');
  expect(secondBody).toBe('{"content":"second"}');
  expect(records).not.toContain('unexpected');
});

test('it records each of two posts that arrive together under its own number', async () => {
  const ctx = await setupTest();

  const results = await Promise.all([
    ctx.runCurl(
      '/api/webhooks/123/token-a',
      '-H',
      'Content-Type: application/json',
      '--data',
      '{"content":"first"}',
    ),
    ctx.runCurl(
      '/api/webhooks/123/token-a',
      '-H',
      'Content-Type: application/json',
      '--data',
      '{"content":"second"}',
    ),
  ]);

  const bodies = await Promise.all([
    ctx.readRecord('bodies/1.json'),
    ctx.readRecord('bodies/2.json'),
  ]);

  expect(results).toStrictEqual([
    { exitCode: 0, stdout: '\n204', stderr: '' },
    { exitCode: 0, stdout: '\n204', stderr: '' },
  ]);

  expect(bodies.toSorted()).toStrictEqual(['{"content":"first"}', '{"content":"second"}']);
});

test('it answers the code its status file holds with discords error body and records the post', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.directory, 'status'), '500\n');

  const result = await ctx.runCurl(
    '/api/webhooks/123/token-a',
    '-H',
    'Content-Type: application/json',
    '--data',
    '{"content":"first"}',
  );

  const requests = await ctx.readRecord('requests');
  const body = await ctx.readRecord('bodies/1.json');

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '{"message": "500: stub-discord-webhook", "code": 0}\n500',
    stderr: '',
  });

  expect(requests).toBe('POST /api/webhooks/123/token-a\n');
  expect(body).toBe('{"content":"first"}');
});

test('it fails closed on a post to another path', async () => {
  const ctx = await setupTest();

  const result = await ctx.runCurl(
    '/api/webhooks/123/token-a/slack',
    '-H',
    'Content-Type: application/json',
    '--data',
    '{"content":"first"}',
  );

  const unexpected = await ctx.readRecord('unexpected');
  const records = await readdir(ctx.directory);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      '{"message":"stub-discord-webhook: unexpected POST /api/webhooks/123/token-a/slack"}\n500',
    stderr: '',
  });

  expect(unexpected).toBe('POST /api/webhooks/123/token-a/slack\n');
  expect(records).not.toContain('requests');
});

test('it fails closed on a post that is not json', async () => {
  const ctx = await setupTest();
  const result = await ctx.runCurl('/api/webhooks/123/token-a', '--data', 'content=first');
  const unexpected = await ctx.readRecord('unexpected');
  const records = await readdir(ctx.directory);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '{"message":"stub-discord-webhook: unexpected POST /api/webhooks/123/token-a"}\n500',
    stderr: '',
  });

  expect(unexpected).toBe('POST /api/webhooks/123/token-a\n');
  expect(records).not.toContain('requests');
});

test('it fails closed on another method', async () => {
  const ctx = await setupTest();
  const result = await ctx.runCurl('/api/webhooks/123/token-a');
  const unexpected = await ctx.readRecord('unexpected');
  const records = await readdir(ctx.directory);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '{"message":"stub-discord-webhook: unexpected GET /api/webhooks/123/token-a"}\n500',
    stderr: '',
  });

  expect(unexpected).toBe('GET /api/webhooks/123/token-a\n');
  expect(records).not.toContain('requests');
});
