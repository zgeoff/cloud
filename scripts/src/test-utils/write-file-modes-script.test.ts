import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './run-bash-script.ts';
import { writeFileModesScript } from './write-file-modes-script.ts';

async function setupTest() {
  const temp = createTempDir('write-file-modes-script-');

  // a path the script must quote
  const command = join(temp.path, "the kettle's", 'print.sh');

  await mkdir(join(temp.path, "the kettle's"));

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(temp.path, 'run.sh'),
    command,
  };
}

test.skipIf(
  process.getuid?.() === 0 && Bun.which('setpriv') === null && process.env['CI'] === undefined,
)('it runs a command whose path holds an apostrophe, with its arguments', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.command, 'printf "%s\\n" "$@"\n');

  const commands = await writeFileModesScript(ctx.script, ctx.command);
  const result = await runBashScript({ ...ctx, args: ['two words', 'one'], commands, env: {} });

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'two words\none\n', stderr: '' });
});

test.each([
  { user: 'root', uid: 0, commands: ['id', 'setpriv'] },
  { user: 'another user', uid: 1000, commands: ['id'] },
])('it names the commands a run as $user links', async (row) => {
  const ctx = await setupTest();
  const commands = await writeFileModesScript(ctx.script, ctx.command, row.uid);

  expect(commands).toStrictEqual(row.commands);
});
