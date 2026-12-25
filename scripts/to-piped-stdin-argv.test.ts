import { expect, test } from 'bun:test';
import { runAttachedProcess } from './run-attached-process.ts';
import { runProcess } from './run-process.ts';
import { toPipedStdinArgv } from './to-piped-stdin-argv.ts';

test('it gives the command a pipe for stdin', async () => {
  const result = await runProcess(toPipedStdinArgv(['test', '-p', '/dev/stdin']), {
    stdin: Buffer.from('water: boiled\n'),
  });

  expect(result.exitCode).toBe(0);
});

test('it gives the command of an attached run a pipe for stdin', async () => {
  const result = await runAttachedProcess(toPipedStdinArgv(['test', '-p', '/dev/stdin']), {
    stdin: Buffer.from('water: boiled\n'),
  });

  expect(result.exitCode).toBe(0);
});

test('it passes a 200,000 byte input through whole', async () => {
  const input = Buffer.alloc(200_000, 'kettle');

  const result = await runProcess(toPipedStdinArgv(['cat']), { stdin: input });

  expect({ exitCode: result.exitCode, stdout: result.stdout }).toStrictEqual({
    exitCode: 0,
    stdout: input,
  });
});

test('it runs the command when the shell options in the environment say to run nothing', async () => {
  const result = await runProcess(toPipedStdinArgv(['cat']), {
    stdin: Buffer.from('water: boiled\n'),
    env: { PATH: process.env['PATH'], SHELLOPTS: 'noexec' },
  });

  expect(result.stdout.toString()).toBe('water: boiled\n');
});

test("it passes the command's exit code through", async () => {
  const result = await runProcess(toPipedStdinArgv(['bash', '-c', 'exit 7']), {
    stdin: Buffer.from('water: boiled\n'),
  });

  expect(result.exitCode).toBe(7);
});

test('it passes each argument to the command as written', async () => {
  const result = await runProcess(
    toPipedStdinArgv(['printf', String.raw`%s\n`, 'two words', '$HOME', '-']),
  );

  expect(result.stdout.toString()).toBe('two words\n$HOME\n-\n');
});

test('it lets a timeout stop the command', async () => {
  const result = await runProcess(toPipedStdinArgv(['sleep', '30']), {
    stdin: Buffer.from('water: boiled\n'),
    timeoutMs: 100,
  });

  expect({ exitCode: result.exitCode, timedOut: result.timedOut }).toStrictEqual({
    exitCode: 143,
    timedOut: true,
  });
});
