import { expect, test } from 'bun:test';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { createStubRacingRestic } from './create-stub-racing-restic.ts';

// echo and false stand in for the real restic, so a test reads what reached it
async function setupTest() {
  const temp = createTempDir('create-stub-racing-restic-');
  const bin = join(temp.path, 'bin');
  const state = join(temp.path, 'state');

  await mkdir(bin);
  await mkdir(state);

  return {
    bin,
    state,
    raceScript: join(temp.path, 'race.sh'),
    races: join(temp.path, 'races'),

    // the stand-in, run as the restore script runs restic
    command: ['env', '-i', `PATH=${bin}:/usr/bin:/bin`, `HOME=${temp.path}`, 'restic'],
  };
}

test('it runs the race script once before the first restore then hands each call on', async () => {
  const ctx = await setupTest();

  await createStubRacingRestic({ ...ctx, realRestic: '/bin/echo' });
  await writeFile(ctx.raceScript, 'echo raced >> "$(dirname "$0")/races"\n');

  const first = await run([...ctx.command, 'restore', 'latest', '--tag', 'set-2']);
  const second = await run([...ctx.command, 'restore', 'latest', '--tag', 'set-3']);

  expect([first, second]).toStrictEqual([
    { exitCode: 0, stdout: 'restore latest --tag set-2\n', stderr: '' },
    { exitCode: 0, stdout: 'restore latest --tag set-3\n', stderr: '' },
  ]);

  await expect(readFile(ctx.races, 'utf8')).resolves.toBe('raced\n');
  await expect(readFile(join(ctx.state, 'log'), 'utf8')).resolves.toBe('["restic-raced"]\n');
});

test('it passes a failed race scripts status through and runs no restic', async () => {
  const ctx = await setupTest();

  await createStubRacingRestic({ ...ctx, realRestic: '/bin/echo' });
  await writeFile(ctx.raceScript, 'echo "race failed" >&2; exit 3\n');

  const result = await run([...ctx.command, 'restore', 'latest']);

  expect(result).toStrictEqual({ exitCode: 3, stdout: '', stderr: 'race failed\n' });

  const stateFiles = await readdir(ctx.state);

  expect(stateFiles).not.toContain('log');
});

test('it hands every other call to the real restic unchanged', async () => {
  const ctx = await setupTest();

  await createStubRacingRestic({ ...ctx, realRestic: '/bin/echo' });
  await writeFile(ctx.raceScript, 'echo raced >> "$(dirname "$0")/races"\n');

  const result = await run([...ctx.command, 'snapshots', '--json']);

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'snapshots --json\n', stderr: '' });

  const stateFiles = await readdir(ctx.state);
  const caseFiles = await readdir(dirname(ctx.races));

  expect(stateFiles).toStrictEqual([]);
  expect(caseFiles).not.toContain('races');
});

test('it passes the real restics exit code through', async () => {
  const ctx = await setupTest();

  await createStubRacingRestic({ ...ctx, realRestic: '/bin/false' });
  await writeFile(ctx.raceScript, '');

  const result = await run([...ctx.command, 'restore', 'latest']);

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: '' });
});
