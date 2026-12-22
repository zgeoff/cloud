import { expect, mock, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runStreamedProcess } from './run-streamed-process.ts';

async function setupTest() {
  const temp = createTempDir('run-streamed-process-');
  const program = join(temp.path, 'program.ts');

  // prints as it comes, and prints what the caller of the run would do next
  await writeFile(
    program,
    [
      `import { runStreamedProcess } from ${JSON.stringify(join(import.meta.dir, 'run-streamed-process.ts'))};`,
      '',
      'const print = (text: string) => { process.stdout.write(text); };',
      'const command = process.argv.slice(2);',
      '',
      'await runStreamedProcess(command, { mergeStderr: true, printOut: print });',
      `print('went on\\n');`,
      '',
    ].join('\n'),
  );

  return {
    tempDirectory: temp.path,

    // a program that runs the command in a process group of its own
    spawnProgram: (command: readonly string[]) =>
      Bun.spawn([process.execPath, program, ...command], {
        cwd: temp.path,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        detached: true,
      }),
  };
}

test('it keeps and prints each stream, with the child s stdin from the buffer', async () => {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  const result = await runStreamedProcess(['sh', '-c', 'cat; echo warned >&2; exit 3'], {
    stdin: Buffer.from('a value\n'),
    printOut,
    printErr,
  });

  expect({
    result,
    out: printOut.mock.calls.flat().join(''),
    err: printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    result: {
      exitCode: 3,
      stdout: Buffer.from('a value\n'),
      stderr: Buffer.from('warned\n'),
      timedOut: false,
    },
    out: 'a value\n',
    err: 'warned\n',
  });
});

test('it merges stderr into stdout in the order the child writes them', async () => {
  const result = await runStreamedProcess(
    ['sh', '-c', 'echo one; echo two >&2; echo three; echo four >&2'],
    { mergeStderr: true },
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from('one\ntwo\nthree\nfour\n'),
    stderr: Buffer.alloc(0),
    timedOut: false,
  });
});

test('it prints a character whole when its bytes come in two chunks', async () => {
  const printOut = mock<(text: string) => void>();

  await runStreamedProcess(
    [
      process.execPath,
      '-e',
      'process.stdout.write(new Uint8Array([0xe2, 0x9c])); setTimeout(() => process.stdout.write(new Uint8Array([0x93, 0x0a])), 100);',
    ],
    { printOut },
  );

  expect(printOut.mock.calls.flat().join('')).toBe('✓\n');
});

test('it runs the child in the folder and the environment given', async () => {
  const ctx = await setupTest();

  const folder = join(ctx.tempDirectory, 'folder');

  await mkdir(folder);

  const result = await runStreamedProcess(['sh', '-c', 'echo "$(basename "$PWD") $EXAMPLE"'], {
    cwd: folder,
    env: { PATH: '/usr/bin:/bin', EXAMPLE: 'given' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from('folder given\n'),
    stderr: Buffer.alloc(0),
    timedOut: false,
  });
});

test('it reports a child ended by a signal as 128 plus its number', async () => {
  const result = await runStreamedProcess(['sh', '-c', 'kill -TERM $$']);

  expect(result).toStrictEqual({
    exitCode: 143,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    timedOut: false,
  });
});

test('it reports a program that is not installed as exit 127', async () => {
  const result = await runStreamedProcess(['no-such-program-here']);

  expect(result).toStrictEqual({
    exitCode: 127,
    stdout: Buffer.alloc(0),
    stderr: Buffer.from(
      'no-such-program-here: Executable not found in $PATH: "no-such-program-here"\n',
    ),
    timedOut: false,
  });
});

test('it prints why a program can not be started to the error stream', async () => {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  const result = await runStreamedProcess(['no-such-program-here'], { printOut, printErr });

  expect({ result, out: printOut.mock.calls, err: printErr.mock.calls }).toStrictEqual({
    result: {
      exitCode: 127,
      stdout: Buffer.alloc(0),
      stderr: Buffer.from(
        'no-such-program-here: Executable not found in $PATH: "no-such-program-here"\n',
      ),
      timedOut: false,
    },
    out: [],
    err: [['no-such-program-here: Executable not found in $PATH: "no-such-program-here"\n']],
  });
});

test('it keeps and prints why a merged run can not be started in stdout', async () => {
  const ctx = await setupTest();

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  // bash reports a missing program itself, so only a PATH without bash fails the spawn
  const result = await runStreamedProcess(['example-program'], {
    env: { PATH: ctx.tempDirectory },
    mergeStderr: true,
    printOut,
    printErr,
  });

  expect({ result, out: printOut.mock.calls, err: printErr.mock.calls }).toStrictEqual({
    result: {
      exitCode: 127,
      stdout: Buffer.from('example-program: Executable not found in $PATH: "bash"\n'),
      stderr: Buffer.alloc(0),
      timedOut: false,
    },
    out: [['example-program: Executable not found in $PATH: "bash"\n']],
    err: [],
  });
});

test.each([
  { signal: 'SIGTERM' as const, group: false, to: 'the program' },
  { signal: 'SIGTERM' as const, group: true, to: 'its process group' },
  { signal: 'SIGINT' as const, group: true, to: 'its process group' },
  { signal: 'SIGHUP' as const, group: false, to: 'the program' },
])(
  'it hands the child one $signal when $to gets two, waits for it and ends by the signal',
  async (row) => {
    const ctx = await setupTest();

    const child = join(ctx.tempDirectory, 'child.ts');

    // says that it stops at the first signal, and counts the signals of the next moment
    await writeFile(
      child,
      [
        'let count = 0;',
        '',
        `process.on('${row.signal}', () => {`,
        '  count += 1;',
        '',
        '  if (count > 1) { return; }',
        '',
        String.raw`  process.stdout.write('stopping\n');`,
        '  setTimeout(() => {',
        String.raw`    process.stdout.write('stopped after ' + count + '\n', () => process.exit(0));`,
        '  }, 200);',
        '});',
        '',
        String.raw`process.stdout.write('ready\n');`,
        'setInterval(() => {}, 60_000);',
        '',
      ].join('\n'),
    );

    const subprocess = ctx.spawnProgram([process.execPath, child]);
    const reader = subprocess.stdout.getReader();

    const ready = await reader.read();

    const target = row.group ? -subprocess.pid : subprocess.pid;

    process.kill(target, row.signal);

    const stopping = await reader.read();

    process.kill(target, row.signal);

    const stopped = await reader.read();

    await subprocess.exited;

    expect({
      out: [ready.value, stopping.value, stopped.value].map((chunk) =>
        Buffer.from(chunk ?? []).toString(),
      ),
      end: await reader.read(),
      signal: subprocess.signalCode,
    }).toStrictEqual({
      out: ['ready\n', 'stopping\n', 'stopped after 1\n'],
      end: { done: true, value: undefined },
      signal: row.signal,
    });
  },
);
