import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';

// A program whose body runs the command, then a second one, and whose cleanup writes a file.
async function setupTest(command: string) {
  const directory = createTempDir('with-held-signals-').path;
  const program = join(directory, 'program.ts');

  await writeFile(
    program,
    `import { writeFile } from 'node:fs/promises';
import { runAttachedProcess } from ${JSON.stringify(join(import.meta.dir, 'run-attached-process.ts'))};
import { withHeldSignals } from ${JSON.stringify(join(import.meta.dir, 'with-held-signals.ts'))};

process.exitCode = await withHeldSignals(runAttachedProcess, async (run) => {
  try {
    const first = await run(['sh', '-c', ${JSON.stringify(command)}]);

    await run(['touch', 'second']);

    return first.exitCode;
  } finally {
    await writeFile('cleaned', '');
  }
});
`,
  );

  return {
    directory,
    start: () =>
      Bun.spawn([process.execPath, program], {
        cwd: directory,
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'pipe',
        detached: true,
      }),
    readFiles: () => ({
      cleaned: existsSync(join(directory, 'cleaned')),
      second: existsSync(join(directory, 'second')),
    }),
  };
}

test('it returns the exit code of the body when no signal comes', async () => {
  const ctx = await setupTest('exit 4');

  await using program = ctx.start();

  const exitCode = await program.exited;

  expect(exitCode).toBe(4);
  expect(ctx.readFiles()).toStrictEqual({ cleaned: true, second: true });
});

test.each([
  { to: 'the whole group', signal: 'SIGINT', group: true, sleep: 'exec sleep 30', trap: '' },
  { to: 'the program alone', signal: 'SIGTERM', group: false, sleep: 'exec sleep 30', trap: '' },
  { to: 'the program alone', signal: 'SIGHUP', group: false, sleep: 'exec sleep 30', trap: '' },
  {
    to: 'the whole group with a command that exits 0 on it',
    signal: 'SIGINT',
    group: true,

    // short sleeps: a SIGINT that lands in a forked sleep before its exec is lost to it, and the
    // shell's trap runs only once that sleep ends; 300 of them bound the shell to about 30 s when no
    // SIGINT comes
    sleep: 'i=0; while [ "$i" -lt 300 ]; do sleep 0.1; i=$((i + 1)); done; exit 1',
    trap: 'trap "exit 0" INT; ',
  },
] as const)('it cleans up, starts no other command and ends by $signal to $to', async (row) => {
  const ctx = await setupTest(`${row.trap}touch started; ${row.sleep}`);

  await using program = ctx.start();

  await waitFor(() => {
    expect(existsSync(join(ctx.directory, 'started'))).toBeTrue();
  });

  const target = row.group ? -program.pid : program.pid;

  process.kill(target, row.signal);

  const stderr = await program.stderr.text();

  await program.exited;

  expect({ signal: program.signalCode, stderr, ...ctx.readFiles() }).toStrictEqual({
    signal: row.signal,
    stderr: '',
    cleaned: true,
    second: false,
  });
});
