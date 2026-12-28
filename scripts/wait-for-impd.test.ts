import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubNixosSsh } from './src/test-utils/create-stub-nixos-ssh.ts';
import { readSwitchCalls } from './src/test-utils/read-switch-calls.ts';

async function setupTest() {
  const temp = createTempDir('wait-for-impd-');
  const stubDirectory = join(temp.path, 'bin');

  createStubNixosSsh(stubDirectory, { host: 'root@home.test', answers: {} });

  // the script's pause between tries, cut to nothing
  await writeFile(join(stubDirectory, 'sleep'), '#!/bin/sh\n', { mode: 0o755 });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'wait-for-impd.sh'),
    args: ['root@home.test'],
    commands: ['timeout'],
    env: {},
  };
}

test('it asks again until impd answers', async () => {
  const ctx = await setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@home.test',
    answers: { impdAnswers: [{ exitCode: 1 }, { exitCode: 1 }, {}] },
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toHaveLength(3);
});

test('it gives up by its limit when every try runs to its timeout', async () => {
  const ctx = await setupTest();

  const clock = join(ctx.tempDirectory, 'clock.sh');

  // bash reads this first. An unset SECONDS stops following the wall clock, so only these move the
  // script's time: a try takes its whole timeout, and a pause its whole time.
  await writeFile(
    clock,
    [
      'unset SECONDS',
      'SECONDS=0',
      'timeout() { SECONDS=$((SECONDS + $3)); echo "try of $3 s ends at $SECONDS" >&2; return 124; }',
      'sleep() { SECONDS=$((SECONDS + $1)); }',
      '',
    ].join('\n'),
  );

  const result = await runBashScript({
    ...ctx,
    env: { BASH_ENV: clock, IMPD_WAIT_SECONDS: '60' },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: [
      'try of 20 s ends at 20',
      'try of 20 s ends at 45',
      'try of 10 s ends at 60',
      'impd did not answer within 60 s',
      '',
    ].join('\n'),
  });
});

test('it gives up once the time it has runs out', async () => {
  const ctx = await setupTest();

  createStubNixosSsh(ctx.stubDirectory, {
    host: 'root@home.test',
    answers: { impdAnswers: [{ exitCode: 1 }] },
  });

  const result = await runBashScript({ ...ctx, env: { IMPD_WAIT_SECONDS: '0' } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'impd did not answer within 0 s\n',
  });
});
