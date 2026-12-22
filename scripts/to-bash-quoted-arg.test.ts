import { expect, test } from 'bun:test';
import { runProcess } from './run-process.ts';
import { toBashQuotedArg } from './to-bash-quoted-arg.ts';

test.each([
  { value: '', quoted: "''" },
  { value: '--yes', quoted: '--yes' },
  { value: '--env-file=../.env', quoted: '--env-file=../.env' },
  { value: 'a b', quoted: String.raw`a\ b` },
  { value: `it's "$HOME"`, quoted: String.raw`it\'s\ \"\$HOME\"` },
  { value: '~/a=~:~b~', quoted: String.raw`\~/a=\~:\~b~` },
  { value: '#a#', quoted: String.raw`\#a#` },
  { value: 'one\ntwo', quoted: String.raw`$'one\ntwo'` },
  { value: `a\\b'c\t"$"`, quoted: String.raw`$'a\\b\'c\t"$"'` },

  // interpolated, because Bun 1.4 escapes a non-ASCII character written inside String.raw
  { value: 'é\u{1}', quoted: String.raw`$'${'é'}\001'` },
])('it quotes $value as bash printf does', async (row) => {
  const printed = await runProcess(['bash', '-c', 'printf %q "$1"', '_', row.value], {
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' },
  });

  expect([
    toBashQuotedArg(row.value),
    {
      exitCode: printed.exitCode,
      stdout: printed.stdout.toString(),
      stderr: printed.stderr.toString(),
    },
  ]).toStrictEqual([row.quoted, { exitCode: 0, stdout: row.quoted, stderr: '' }]);
});
