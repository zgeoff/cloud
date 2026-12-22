import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { makeLoggedRunner } from '../../make-logged-runner.ts';
import { buildStubRunner } from './build-stub-runner.ts';
import type { StubHandler } from './build-stub-runner.ts';
import { createLoggedHandler } from './create-logged-handler.ts';

function setupTest() {
  const logPath = join(createTempDir('create-logged-handler-').path, 'build.log');

  return {
    logPath,
    runWith: (handler: StubHandler) =>
      makeLoggedRunner(buildStubRunner(createLoggedHandler(handler)).run, logPath),
  };
}

test('it writes the answer of a logged command to the log', async () => {
  const ctx = setupTest();
  const run = ctx.runWith(() => ({ exitCode: 3, stdout: 'out\n', stderr: 'err\n' }));

  const result = await run(['tool', 'arg']);

  expect({ exitCode: result.exitCode, stdout: result.stdout.toString() }).toStrictEqual({
    exitCode: 3,
    stdout: '',
  });

  const log = await readFile(ctx.logPath, 'utf8');

  expect(log).toBe('out\nerr\n');
});

test('it returns a stdout that the caller keeps', async () => {
  const ctx = setupTest();
  const run = ctx.runWith(() => ({ stdout: 'kept\n', stderr: 'err\n' }));

  const result = await run(['tool'], { captureStdout: true });

  expect(result.stdout.toString()).toBe('kept\n');

  const log = await readFile(ctx.logPath, 'utf8');

  expect(log).toBe('err\n');
});

test('it fails a logged command that no handler takes, and logs it', async () => {
  const ctx = setupTest();
  const run = ctx.runWith(() => {});

  const result = await run(['tool']);

  expect(result.exitCode).toBe(97);

  const log = await readFile(ctx.logPath, 'utf8');

  expect(log).toBe('unexpected: ["tool"]\n');
});

test('it leaves a call that no logged runner made to the next handler', async () => {
  const handler = createLoggedHandler(() => ({}));

  const answer = await handler({ argv: ['docker', 'ps'], stdin: '', options: {} });

  expect(answer).toBeUndefined();
});
