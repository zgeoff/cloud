import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

function setupTest() {
  const temp = createTempDir('check-nixie-ready-');
  const stubDirectory = join(temp.path, 'bin');

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'check-nixie-ready.sh'),
    commands: ['mktemp', 'rm', 'seq', 'jq', 'tail'],

    // the pause between tries, recorded and returning at once
    sleep: createStubBin(stubDirectory, 'sleep'),
  };
}

test('it prints its usage without a host', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });
  createStubBin(ctx.stubDirectory, 'ssh', { answers: [] });

  const result = await runBashScript({ ...ctx, args: [], env: {} });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: check-nixie-ready.sh <host>\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).filter(
      (call) => call.name !== 'sleep' && call.name !== 'timeout',
    ),
  ).toStrictEqual([]);
});

test('it requires a successful v2 report and allows a failed advisory part', async () => {
  const ctx = setupTest();

  const ready =
    '{"status":"ready","parts":[{"part":"store","isReady":true},{"part":"advice","isReady":false,"reason":"late"}]}';

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      { args: [], stdout: '{"status":"ready","parts":{}}' },
      { args: [], stdout: '{"status":"ready","parts":[]}' },
      { args: [], stdout: '{"status":"ready","parts":[{"part":"store"}]}' },
      { args: [], stdout: ready, exitCode: 1 },
      { args: [], stdout: ready },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['example.test'], env: {} });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '== nixie v2 ready\n', stderr: '' });
  expect(ctx.sleep.readCalls()).toHaveLength(4);
});

test('it fails closed on degraded v2 health without logging report contents', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', {
    answers: [
      {
        args: [],
        stdout:
          '{"status":"degraded","parts":[{"part":"host","isReady":false,"reason":"fixture"}]}',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['example.test'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'nixie is not ready after 30 tries: nixie v2 did not report ready\n',
  });
});

test('it retries unready and degraded status-only responses until v2 is ready', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      { args: [], stdout: '{"status":"unready"}', exitCode: 1 },
      { args: [], stdout: '{"status":"degraded"}' },
      { args: [], stdout: '{"status":"ready"}' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['example.test'], env: {} });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '== nixie v2 ready\n', stderr: '' });
  expect(ctx.sleep.readCalls()).toHaveLength(2);
});
