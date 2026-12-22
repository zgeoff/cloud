import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

function setupTest() {
  const temp = createTempDir('wait-for-k3s-api-');
  const stubDirectory = join(temp.path, 'bin');

  createStubBin(stubDirectory, 'sleep');

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'wait-for-k3s-api.sh'),
    commands: ['dirname', 'jq', 'seq'],

    // the calls the script makes
    curl: ['curl', '-sk', '-o', '/dev/null', '--max-time', '5', 'https://geoffcloud:6443/livez'],
    pause: ['sleep', '2'],
  };
}

test('it returns at once when the first try answers', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'curl', {
    answers: [{ args: ctx.curl.slice(1) }],
  });

  const result = await runBashScript({ ...ctx, args: [], env: {} });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.curl]);
});

test('it pauses 2 seconds after each try that does not answer', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'curl', {
    answers: [
      // curl -s exits 28 when no answer comes within --max-time; curl.se/docs/manpage.html
      ...Array.from({ length: 2 }, () => ({ args: ctx.curl.slice(1), exitCode: 28 })),
      { args: ctx.curl.slice(1) },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [], env: {} });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.curl, ctx.pause, ctx.curl, ctx.pause, ctx.curl]);
});

test('it returns when the last of 30 tries answers', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'curl', {
    answers: [
      // curl -s exits 28 when no answer comes within --max-time; curl.se/docs/manpage.html
      ...Array.from({ length: 29 }, () => ({ args: ctx.curl.slice(1), exitCode: 28 })),
      { args: ctx.curl.slice(1) },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [], env: {} });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([...Array.from({ length: 29 }, () => [ctx.curl, ctx.pause]).flat(), ctx.curl]);
});

test('it fails naming the api after 30 tries that do not answer', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'curl', {
    answers: [{ args: ctx.curl.slice(1), exitCode: 28 }],
  });

  const result = await runBashScript({ ...ctx, args: [], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "k3s's API on geoffcloud:6443 did not answer\n",
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual(Array.from({ length: 30 }, () => [ctx.curl, ctx.pause]).flat());
});
