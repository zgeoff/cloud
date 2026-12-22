import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from '../../../scripts/src/test-utils/run-bash-script.ts';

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

    // fails only the copy of a bucket named broken
    rclone: createStubBin(stubDirectory, 'rclone', {
      answers: [{ args: ['copy', 'garage:broken'], exitCode: 7 }, { args: [] }],
    }),
  };
}

test('it copies each named bucket to its own folder of the target by checksum', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    args: [ctx.backup, 'facts', 'blobs'],
    env: { PEPYS_BACKUP_BUCKET: 'pepys-backup' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'copied facts\ncopied blobs\n', stderr: '' });

  expect(ctx.rclone.readCalls().map((call) => call.argv)).toStrictEqual([
    ['copy', 'garage:facts', 'r2:pepys-backup/facts', '--checksum'],
    ['copy', 'garage:blobs', 'r2:pepys-backup/blobs', '--checksum'],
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
    ['copy', 'garage:broken', 'r2:pepys-backup/broken', '--checksum'],
  ]);
});

test('it refuses to run without a target bucket', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: [ctx.backup, 'facts'], env: {} });

  // the exit status of a failed ${name:?} expansion differs between shells, as does its line
  expect({
    failed: result.exitCode !== 0,
    stdout: result.stdout,
    stderr: result.stderr,
  }).toStrictEqual({
    failed: true,
    stdout: '',
    stderr: expect.toInclude('set PEPYS_BACKUP_BUCKET'),
  });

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
