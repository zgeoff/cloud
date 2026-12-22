import { expect, onTestFinished, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { waitForExit } from './wait-for-exit.ts';
import { waitForFile } from './wait-for-file.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'wait-for-exit-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  return { directory };
}

test('it reports a child that exits under a parent that never reaps it as exited', async () => {
  const ctx = await setupTest();

  const pidFile = join(ctx.directory, 'pid');

  // the exec'd sleep never reaps the background child, so it stays a zombie; fd 3 carries stdin to
  // it, since bash points a background command's stdin at /dev/null
  const parent = Bun.spawn(
    [
      'bash',
      '-c',
      'exec 3<&0; read -r _ <&3 & echo $! > "$1"; exec sleep 30 3<&-',
      'bash',
      pidFile,
    ],
    { stdin: 'pipe' },
  );

  onTestFinished(() => {
    parent.kill('SIGKILL');
  });

  await waitForFile(pidFile);

  const text = await readFile(pidFile, 'utf8');

  const pid = Number(text);

  // bash reaps a child that exits before the exec, so the child exits only once sleep runs
  await waitFor(async () => {
    const command = await readFile(`/proc/${parent.pid}/comm`, 'utf8');

    if (command !== 'sleep\n') {
      throw new Error(`the parent runs ${command.trim()}, not sleep`);
    }
  });

  await parent.stdin.end();

  const isExited = await waitForExit(pid);

  expect(isExited).toBe(true);
  expect(existsSync(`/proc/${pid}`)).toBe(true);
});

test('it reports a process that runs past its second as running', async () => {
  const child = Bun.spawn(['sleep', '30']);

  onTestFinished(() => {
    child.kill('SIGKILL');
  });

  const isExited = await waitForExit(child.pid);

  expect(isExited).toBe(false);
});
