import { expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { makeLoggedRunner } from './make-logged-runner.ts';
import { runAttachedProcess } from './run-attached-process.ts';

async function setupTest() {
  const logPath = join(createTempDir("make-logged-runner-it's-").path, 'build.log');

  await writeFile(logPath, 'before\n');

  return {
    run: makeLoggedRunner(runAttachedProcess, logPath),
    readLog: () => readFile(logPath, 'utf8'),
  };
}

test('it appends both streams to the log in the order the command writes them', async () => {
  const ctx = await setupTest();

  const result = await ctx.run([
    'sh',
    '-c',
    'echo "$1"; echo two >&2; echo three; exit 3',
    '_',
    'a b',
  ]);

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    timedOut: false,
  });

  const log = await ctx.readLog();

  expect(log).toBe('before\na b\ntwo\nthree\n');
});

test('it keeps a captured stdout out of the log', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['sh', '-c', 'echo kept; echo logged >&2'], { captureStdout: true });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from('kept\n'),
    stderr: Buffer.alloc(0),
    timedOut: false,
  });

  const log = await ctx.readLog();

  expect(log).toBe('before\nlogged\n');
});

test('it logs a program that is not installed', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['no-such-program-here']);

  expect(result).toStrictEqual({
    exitCode: 127,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    timedOut: false,
  });

  const log = await ctx.readLog();

  expect(log).toBe('before\nbash: line 1: exec: no-such-program-here: not found\n');
});
