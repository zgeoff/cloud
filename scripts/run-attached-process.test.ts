import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { runAttachedProcess } from './run-attached-process.ts';

test('it keeps an attached program s stdout when asked, with its stdin from the buffer', async () => {
  const result = await runAttachedProcess(['sh', '-c', 'cat; exit 3'], {
    stdin: Buffer.from('a value\n'),
    captureStdout: true,
  });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: Buffer.from('a value\n'),
    stderr: Buffer.alloc(0),
    timedOut: false,
  });
});

test('it runs an attached program in the folder given', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'run-attached-'));

  onTestFinished(() => rm(directory, { recursive: true }));

  const result = await runAttachedProcess(['sh', '-c', 'basename "$PWD"'], {
    cwd: directory,
    captureStdout: true,
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from(`${basename(directory)}\n`),
    stderr: Buffer.alloc(0),
    timedOut: false,
  });
});

test('it reports an attached program ended by a signal as 128 plus its number', async () => {
  const result = await runAttachedProcess(['sh', '-c', 'kill -TERM $$']);

  expect(result).toStrictEqual({
    exitCode: 143,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    timedOut: false,
  });
});

test('it reports an attached program that is not installed as exit 127', async () => {
  const result = await runAttachedProcess(['no-such-program-here']);

  expect(result).toStrictEqual({
    exitCode: 127,
    stdout: Buffer.alloc(0),
    stderr: Buffer.from(
      'no-such-program-here: Executable not found in $PATH: "no-such-program-here"\n',
    ),
    timedOut: false,
  });
});
