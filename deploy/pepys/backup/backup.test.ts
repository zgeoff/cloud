import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

async function setupTest() {
  const temp = createTempDir('pepys-backup-');
  const stubDirectory = join(temp.path, 'bin');
  const script = join(temp.path, 'run.sh');

  // the script's own shebang is sh, which CI's runner links to dash, as the rclone image has
  await writeFile(script, 'exec sh "$@"\n');

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script,
    backup: join(import.meta.dir, 'backup.sh'),
    commands: ['sh'],

    // fails only the sync of a bucket named broken
    rclone: createStubBin(stubDirectory, 'rclone', {
      answers: [{ args: ['sync', 'garage:broken'], exitCode: 7 }, { args: [] }],
    }),

    // the run's start time, which names the folder that the run moves objects to
    date: createStubBin(stubDirectory, 'date', {
      answers: [{ args: ['-u', '+%Y%m%dT%H%M%SZ'], stdout: '20260101T040000Z\n' }],
    }),
  };
}

test('it syncs each named bucket to its own folder by checksum and keeps what goes under deleted/', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    args: [ctx.backup, 'facts', 'blobs'],
    env: { PEPYS_BACKUP_BUCKET: 'pepys-backup' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'copied facts\ncopied blobs\n', stderr: '' });

  expect(ctx.rclone.readCalls().map((call) => call.argv)).toStrictEqual([
    [
      'sync',
      'garage:facts',
      'r2:pepys-backup/facts',
      '--checksum',
      '--retries',
      '1',
      '--backup-dir',
      'r2:pepys-backup/deleted/facts/20260101T040000Z',
    ],
    [
      'sync',
      'garage:blobs',
      'r2:pepys-backup/blobs',
      '--checksum',
      '--retries',
      '1',
      '--backup-dir',
      'r2:pepys-backup/deleted/blobs/20260101T040000Z',
    ],
  ]);
});

test('it stops at the first bucket that fails and copies no later one', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    args: [ctx.backup, 'broken', 'facts'],
    env: { PEPYS_BACKUP_BUCKET: 'pepys-backup' },
  });

  expect(result).toStrictEqual({ exitCode: 7, stdout: '', stderr: '' });

  expect(ctx.rclone.readCalls().map((call) => call.argv)).toStrictEqual([
    [
      'sync',
      'garage:broken',
      'r2:pepys-backup/broken',
      '--checksum',
      '--retries',
      '1',
      '--backup-dir',
      'r2:pepys-backup/deleted/broken/20260101T040000Z',
    ],
  ]);
});

test('it refuses to run without a target bucket', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: [ctx.backup, 'facts'], env: {} });

  // the exit status of a failed ${name:?} expansion differs between shells, as does its line
  expect({
    failed: result.exitCode !== 0,
    stdout: result.stdout,
    isNamed: result.stderr.includes('set PEPYS_BACKUP_BUCKET'),
  }).toStrictEqual({ failed: true, stdout: '', isNamed: true });

  expect(ctx.rclone.readCalls()).toStrictEqual([]);
});

test('it refuses to run without a bucket to copy', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    args: [ctx.backup],
    env: { PEPYS_BACKUP_BUCKET: 'pepys-backup' },
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: backup.sh <bucket>...\n',
  });

  expect(ctx.rclone.readCalls()).toStrictEqual([]);
});
