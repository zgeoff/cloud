// The backup script as its CronJob runs it, in the pinned rclone image, with one pinned Garage as
// both remotes; not R2, its lifecycle rules or k3s.
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { run } from '@zgeoff/testing/process';
import { createRunID } from '../../../scripts/src/test-utils/create-run-id.ts';
import { readRequiredEnv } from '../../../scripts/src/test-utils/read-required-env.ts';
import { registerDockerCleanup } from '../../../scripts/src/test-utils/register-docker-cleanup.ts';
import { runChecked } from '../../../scripts/src/test-utils/run-checked.ts';

async function setupTest() {
  const name = `pepys-backup-${createRunID()}`;
  const garage = `${name}-garage`;
  const keyID = `GK${'0'.repeat(24)}`;
  const secretKey = '1'.repeat(64);

  // the user and security settings of every pepys container
  const security = [
    '--user',
    '65532:65532',
    '--read-only',
    '--security-opt',
    'no-new-privileges',
    '--cap-drop',
    'ALL',
    '--tmpfs',
    '/tmp',
  ];

  registerDockerCleanup({ containers: [garage, `${name}-rclone`] });

  const packageScript = 'bun run test:pepys-backup-fixture';
  const garageImage = readRequiredEnv('PEPYS_GARAGE_IMAGE', packageScript);
  const rcloneImage = readRequiredEnv('PEPYS_RCLONE_IMAGE', packageScript);

  await runChecked([
    'docker',
    'run',
    '-d',
    '--name',
    garage,
    ...security,
    '--tmpfs',
    '/var/lib/garage',
    '-v',
    `${join(import.meta.dir, '../garage.toml')}:/etc/garage/garage.toml:ro`,
    '-e',
    'GARAGE_CONFIG_FILE=/etc/garage/garage.toml',
    '-e',
    `GARAGE_RPC_SECRET=${'2'.repeat(64)}`,
    '-e',
    `GARAGE_DEFAULT_ACCESS_KEY=${keyID}`,
    '-e',
    `GARAGE_DEFAULT_SECRET_KEY=${secretKey}`,
    '-e',
    'GARAGE_DEFAULT_BUCKET=facts',
    garageImage,
    '/garage',
    'server',
    '--single-node',
    '--default-bucket',
  ]);

  await waitFor(
    async () => {
      const info = await run(['docker', 'exec', garage, '/garage', 'bucket', 'info', 'facts']);

      expect(info.exitCode).toBe(0);
    },
    { timeoutMs: 60_000 },
  );

  await runChecked(['docker', 'exec', garage, '/garage', 'bucket', 'create', 'target']);

  await runChecked([
    'docker',
    'exec',
    garage,
    '/garage',
    'bucket',
    'allow',
    '--read',
    '--write',
    'target',
    '--key',
    keyID,
  ]);

  const remotes = ['GARAGE', 'R2'].flatMap((remote) => [
    `RCLONE_CONFIG_${remote}_TYPE=s3`,
    `RCLONE_CONFIG_${remote}_PROVIDER=${remote === 'R2' ? 'Cloudflare' : 'Other'}`,
    `RCLONE_CONFIG_${remote}_ENDPOINT=http://127.0.0.1:3900`,
    `RCLONE_CONFIG_${remote}_REGION=garage`,
    `RCLONE_CONFIG_${remote}_ACCESS_KEY_ID=${keyID}`,
    `RCLONE_CONFIG_${remote}_SECRET_ACCESS_KEY=${secretKey}`,
    `RCLONE_CONFIG_${remote}_NO_CHECK_BUCKET=true`,
  ]);

  // a shell in the rclone image, as the pod's user on a read-only root, beside Garage
  const buildContainerArgs = (shellArgs: readonly string[], env: readonly string[]) => [
    'docker',
    'run',
    '--rm',
    '--name',
    `${name}-rclone`,
    '--network',
    `container:${garage}`,
    ...security,
    '--memory',
    '512m',
    '-v',
    `${join(import.meta.dir, 'backup.sh')}:/opt/pepys-backup/backup.sh:ro`,
    ...[...remotes, 'HOME=/tmp', 'PEPYS_BACKUP_BUCKET=target', ...env].flatMap((entry) => [
      '-e',
      entry,
    ]),
    '--entrypoint',
    '/bin/sh',
    rcloneImage,
    ...shellArgs,
  ];

  const runShell = (script: string) => runChecked(buildContainerArgs(['-c', script], []));

  return {
    runShell,

    // the script as the CronJob runs it, on the facts bucket, with any variable replaced
    runBackup: (...env: readonly string[]) =>
      run(buildContainerArgs(['/opt/pepys-backup/backup.sh', 'facts'], env)),

    // every object of the backup bucket, as key=contents, with each run's folder under deleted/
    // numbered oldest first
    readBackup: async () => {
      const listing = await runShell(
        'rclone lsf -R --files-only r2:target | sort | while read -r key; do echo "$key=$(rclone cat "r2:target/$key")"; done',
      );

      const stamps = [...new Set(listing.stdout.match(/\d{8}T\d{6}Z/gu))].toSorted();

      return listing.stdout
        .split('\n')
        .filter(Boolean)
        .map((line) =>
          line.replace(/\d{8}T\d{6}Z/u, (stamp) => `run-${stamps.indexOf(stamp) + 1}`),
        );
    },

    // every object of the backup bucket with the time R2 would count its age from
    readUploadTimes: async () => {
      const listing = await runShell(
        'rclone lsf -R --files-only --format tp --time-format 2006-01-02T15:04:05.000000000 --use-server-modtime r2:target | sort',
      );

      return listing.stdout;
    },
  };
}

test('it moves what the bucket removed or replaced under deleted/', async () => {
  const ctx = await setupTest();

  await ctx.runShell(
    'echo one | rclone rcat garage:facts/wal/1 && echo two | rclone rcat garage:facts/wal/2 && echo old | rclone rcat garage:facts/manifest',
  );

  await ctx.runBackup();

  await ctx.runShell(
    'rclone deletefile garage:facts/wal/1 && echo new | rclone rcat garage:facts/manifest',
  );

  const result = await ctx.runBackup();
  const backup = await ctx.readBackup();

  expect({ exitCode: result.exitCode, stdout: result.stdout, backup }).toStrictEqual({
    exitCode: 0,
    stdout: 'copied facts\n',
    backup: [
      'deleted/facts/run-1/manifest=old',
      'deleted/facts/run-1/wal/1=one',
      'facts/manifest=new',
      'facts/wal/2=two',
    ],
  });
});

test('it keeps each version of a key that three runs replaced', async () => {
  const ctx = await setupTest();

  await ctx.runShell('echo one | rclone rcat garage:facts/manifest');
  await ctx.runBackup();
  await ctx.runShell('echo two | rclone rcat garage:facts/manifest');
  await ctx.runBackup();
  await ctx.runShell('echo three | rclone rcat garage:facts/manifest');

  // a run's folder is named to the second, and the pod's retries are further apart than that
  const second = Math.floor(Date.now() / 1000);

  await waitFor(() => {
    expect(Math.floor(Date.now() / 1000)).toBeGreaterThan(second);
  });

  await ctx.runBackup();

  const backup = await ctx.readBackup();

  expect(backup).toStrictEqual([
    'deleted/facts/run-1/manifest=one',
    'deleted/facts/run-2/manifest=two',
    'facts/manifest=three',
  ]);
});

test('it moves nothing when the source refuses the listing', async () => {
  const ctx = await setupTest();

  await ctx.runShell('echo one | rclone rcat garage:facts/wal/1');
  await ctx.runBackup();

  const result = await ctx.runBackup(`RCLONE_CONFIG_GARAGE_SECRET_ACCESS_KEY=${'3'.repeat(64)}`);
  const backup = await ctx.readBackup();

  expect({ failed: result.exitCode !== 0, stdout: result.stdout, backup }).toStrictEqual({
    failed: true,
    stdout: '',
    backup: ['facts/wal/1=one'],
  });
});

// a folder that the pod's user can't read fails the listing part way, after rclone has seen the
// changed key; a folder on disk stands in for Garage, which can't be made to fail on one prefix
test('it moves no removed object when part of the source listing fails', async () => {
  const ctx = await setupTest();

  const result = await ctx.runShell(
    [
      'mkdir -p /tmp/source/facts/wal && cd /tmp/source',
      'echo old > facts/manifest && echo one > facts/wal/1',
      'export RCLONE_CONFIG_GARAGE_TYPE=local',
      'sh /opt/pepys-backup/backup.sh facts > /dev/null',
      'echo new > facts/manifest && rm facts/wal/1 && mkdir -m 000 facts/zz',
      'sh /opt/pepys-backup/backup.sh facts 2> /dev/null || echo failed',
    ].join('\n'),
  );

  const backup = await ctx.readBackup();

  expect({ stdout: result.stdout, backup }).toStrictEqual({
    stdout: 'failed\n',
    backup: ['deleted/facts/run-1/manifest=old', 'facts/manifest=new', 'facts/wal/1=one'],
  });
});

test('it uploads and moves nothing on a second run with no change', async () => {
  const ctx = await setupTest();

  await ctx.runShell('echo one | rclone rcat garage:facts/wal/1');
  await ctx.runBackup();

  const before = await ctx.readUploadTimes();
  const result = await ctx.runBackup();
  const after = await ctx.readUploadTimes();

  expect({ exitCode: result.exitCode, after }).toStrictEqual({ exitCode: 0, after: before });
});

test('it moves every copy under deleted/ when the bucket is empty', async () => {
  const ctx = await setupTest();

  await ctx.runShell(
    'echo one | rclone rcat garage:facts/wal/1 && echo two | rclone rcat garage:facts/wal/2',
  );

  await ctx.runBackup();
  await ctx.runShell('rclone delete garage:facts');

  const result = await ctx.runBackup();
  const backup = await ctx.readBackup();

  expect({ exitCode: result.exitCode, backup }).toStrictEqual({
    exitCode: 0,
    backup: ['deleted/facts/run-1/wal/1=one', 'deleted/facts/run-1/wal/2=two'],
  });
});
