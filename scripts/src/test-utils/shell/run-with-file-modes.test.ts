// As root, a denied write shows that the command lost the capabilities that pass a mode. As any other
// user, it shows that the command runs unchanged.
import { expect, test } from 'bun:test';
import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from '../run-bash-script.ts';
import { writeFileModesScript } from '../write-file-modes-script.ts';

async function setupTest() {
  const temp = createTempDir('run-with-file-modes-');
  const script = join(temp.path, 'run.sh');
  const command = join(temp.path, 'command.sh');

  await writeFile(command, 'exec "$@"\n');

  const fileModesCommands = await writeFileModesScript(script, command);

  return {
    tree: temp.path,
    runWithFileModes: (...args: readonly string[]) =>
      runBashScript({
        script,
        args,
        stubDirectory: join(temp.path, 'bin'),
        tempDirectory: temp.path,
        commands: ['bash', 'id', 'mktemp', ...fileModesCommands],
        env: {},
      }),
  };
}

test('it runs the command with its arguments and returns its exit status', async () => {
  const ctx = await setupTest();

  const result = await ctx.runWithFileModes(
    'bash',
    '-c',
    'printf "%s|" "$@"; exit 3',
    'bash',
    'one two',
    'three',
  );

  expect(result).toStrictEqual({ exitCode: 3, stdout: 'one two|three|', stderr: '' });
});

test('it keeps the callers uid', async () => {
  const ctx = await setupTest();
  const result = await ctx.runWithFileModes('id', '-u');

  expect(result).toStrictEqual({ exitCode: 0, stdout: `${process.getuid?.()}\n`, stderr: '' });
});

test('it denies an append to a file without write permission', async () => {
  const ctx = await setupTest();

  const notes = join(ctx.tree, 'notes');

  await writeFile(notes, 'first line\n');
  await chmod(notes, 0o444);

  const result = await ctx.runWithFileModes(
    'bash',
    '-c',
    'echo second line >> "$1"',
    'bash',
    notes,
  );

  const text = await Bun.file(notes).text();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `bash: line 1: ${notes}: Permission denied\n`,
  });

  expect(text).toBe('first line\n');
});

test('it denies a create in a directory without write permission', async () => {
  const ctx = await setupTest();

  const locked = join(ctx.tree, 'locked');

  await mkdir(locked);
  await chmod(locked, 0o500);

  const result = await ctx.runWithFileModes('mktemp', join(locked, 'draft.XXXXXX'));
  const entries = await readdir(locked);

  // GNU coreutils' message, or that of uutils coreutils 0.10.0, which names the random file it tried
  expect({
    ...result,
    stderr: result.stderr.replace(/draft\.[A-Za-z0-9]{6}"$/mu, 'draft.<random>"'),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: expect.toBeOneOf([
      `mktemp: failed to create file via template '${locked}/draft.XXXXXX': Permission denied\n`,
      `mktemp: Permission denied (os error 13) at path "${locked}/draft.<random>"\n`,
    ]),
  });

  expect(entries).toStrictEqual([]);
});

test('it fails the write test for a file without write permission', async () => {
  const ctx = await setupTest();

  const device = join(ctx.tree, 'device');

  await writeFile(device, '');
  await chmod(device, 0o400);

  const result = await ctx.runWithFileModes('bash', '-c', '[ -w "$1" ]', 'bash', device);

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: '' });
});

test('it lets the command write where the mode allows it', async () => {
  const ctx = await setupTest();

  const notes = join(ctx.tree, 'notes');
  const created = join(ctx.tree, 'created');

  await writeFile(notes, 'first line\n');

  const result = await ctx.runWithFileModes(
    'bash',
    '-c',
    'echo second line >> "$1" && echo new > "$2"',
    'bash',
    notes,
    created,
  );

  const notesText = await Bun.file(notes).text();
  const createdText = await Bun.file(created).text();

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(notesText).toBe('first line\nsecond line\n');
  expect(createdText).toBe('new\n');
});
