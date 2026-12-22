import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { runAttachedProcess, runProcess } from './run-process.ts';
import { removeDescendant } from './src/test-utils/remove-descendant.ts';
import { waitForFile } from './src/test-utils/wait-for-file.ts';

test('it passes each argv element to the program whole, with no shell to split or expand it', async () => {
  const result = await runProcess(['printf', '%s|', 'two words', '$HOME', '*', "it's"]);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from("two words|$HOME|*|it's|"),
    stderr: Buffer.from(''),
    timedOut: false,
  });
});

test('it gives the program the stdin buffer whole, NUL bytes included', async () => {
  const result = await runProcess(['od', '-An', '-c'], { stdin: Buffer.from('a\0b\n') });

  expect(result.stdout.toString().trim()).toBe(String.raw`a  \0   b  \n`);
});

test('it gives the program an empty stdin without a buffer', async () => {
  const result = await runProcess(['wc', '-c']);

  expect(result.stdout.toString().trim()).toBe('0');
});

test('it returns the exit code and stderr of a program that fails', async () => {
  const result = await runProcess(['bash', '-c', 'echo out; echo err >&2; exit 3']);

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: Buffer.from('out\n'),
    stderr: Buffer.from('err\n'),
    timedOut: false,
  });
});

test('it exits 127 for a program that is not installed', async () => {
  const result = await runProcess(['run-process-test-no-such-program']);

  expect(result.exitCode).toBe(127);
  expect(result.stderr.toString()).toStartWith('run-process-test-no-such-program: ');
  expect(result.timedOut).toBe(false);
});

test('it stops a program that outlives its timeout with SIGTERM', async () => {
  const result = await runProcess(['tail', '-f', '/dev/null'], { timeoutMs: 50 });

  expect(result.exitCode).toBe(143);
  expect(result.timedOut).toBe(true);
});

test('it stops a program with SIGTERM when its signal aborts, and reports no timeout', async () => {
  const controller = new AbortController();

  const running = runProcess(['tail', '-f', '/dev/null'], { signal: controller.signal });

  controller.abort();

  const result = await running;

  expect(result.exitCode).toBe(143);
  expect(result.timedOut).toBe(false);
});

test('it stops a program that ignores SIGTERM with SIGKILL when its forceStop aborts', async () => {
  const controller = new AbortController();

  const running = runProcess(['bash', '-c', 'trap "" TERM; while :; do sleep 0.05; done'], {
    forceStop: controller.signal,
  });

  controller.abort();

  const result = await running;

  expect(result.exitCode).toBe(137);
  expect(result.timedOut).toBe(false);
});

test('it reports a program that dies of its own SIGTERM as no timeout', async () => {
  const result = await runProcess(['bash', '-c', 'kill -TERM $$'], { timeoutMs: 60_000 });

  expect(result.exitCode).toBe(143);
  expect(result.timedOut).toBe(false);
});

test('it runs the program in the directory and with only the environment it names', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'run-process-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  const result = await runProcess(['bash', '-c', 'pwd; env | sort'], {
    cwd: directory,
    env: { PATH: process.env['PATH'], RUN_PROCESS_TEST: 'set' },
  });

  const lines = result.stdout.toString().split('\n');

  expect(lines[0]).toBe(directory);
  expect(lines).toIncludeAllMembers(['RUN_PROCESS_TEST=set']);
  expect(lines.filter((line) => line.startsWith('HOME='))).toStrictEqual([]);
});

test('it sends SIGTERM to the program’s descendants when its signal aborts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'run-process-'));

  const pidFile = join(directory, 'pid');

  onTestFinished(() => removeDescendant(directory, pidFile));

  const controller = new AbortController();

  // the grandchild holds the pipes, so without its SIGTERM the test times out
  const running = runProcess(['bash', '-c', 'sleep 30 & echo $! > "$1"; wait', 'bash', pidFile], {
    signal: controller.signal,
  });

  await waitForFile(pidFile);

  controller.abort();

  const result = await running;

  expect(result.exitCode).toBe(143);
});

test('it stops reading the pipes that a descendant outside its group holds once forceStop kills the program', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'run-process-'));

  const pidFile = join(directory, 'pid');

  onTestFinished(() => removeDescendant(directory, pidFile));

  const controller = new AbortController();

  const running = runProcess(
    ['bash', '-c', 'setsid sleep 30 & echo $! > "$1"; echo started; wait', 'bash', pidFile],
    { forceStop: controller.signal },
  );

  await waitForFile(pidFile);

  controller.abort();

  const result = await running;

  expect(result.exitCode).toBe(137);
});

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
