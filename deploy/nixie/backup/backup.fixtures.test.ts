// nixie's backup job as its CronJob runs it, in the pinned images, against a running nixie and a
// local restic repository, then a restore that a second nixie starts on; not R2 or k3s.
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { run } from '@zgeoff/testing/process';
import { createRunID } from '../../../scripts/src/test-utils/create-run-id.ts';
import { pullPinnedImage } from '../../../scripts/src/test-utils/pull-pinned-image.ts';
import { readStackImage } from '../../../scripts/src/test-utils/read-stack-image.ts';
import { registerDockerCleanup } from '../../../scripts/src/test-utils/register-docker-cleanup.ts';
import { runChecked } from '../../../scripts/src/test-utils/run-checked.ts';

// BACKUP_IMAGE names a local build of images/atc-gateway/backup to run in the pinned one's place.
async function setupTest() {
  const name = `nixie-backup-${createRunID()}`;
  const stack = join(import.meta.dir, '../../../infra/Pulumi.prod.yaml');

  registerDockerCleanup({
    containers: [`${name}-server`, `${name}-restored`, `${name}-command`],
    volumes: [`${name}-data`, `${name}-key`, `${name}-repo`, `${name}-restore`],
  });

  const nixieImage = await readStackImage(stack, 'geoff-cloud:nixie', 'image');
  const pinned = await readStackImage(stack, 'geoff-cloud:atcGateway', 'backupImage');

  const image = process.env['BACKUP_IMAGE'] ?? pinned;

  await pullPinnedImage(nixieImage);
  await pullPinnedImage(image);

  const locked = [
    '--user',
    '10001:10001',
    '--read-only',
    '--security-opt',
    'no-new-privileges',
    '--cap-drop',
    'ALL',
    '--network',
    'none',
    '--tmpfs',
    '/tmp',
  ];

  const script = [
    '-v',
    `${join(import.meta.dir, 'backup.sh')}:/opt/backup.sh:ro`,
    '-e',
    'OUTGOING=/data/outgoing',
    '--entrypoint',
    '/bin/sh',
  ];

  const key = ['-v', `${name}-key:/run/secrets:ro`];
  const files = ['-e', 'NIXIE_FILES_DIR=/data/files'];
  const live = ['-v', `${name}-data:/data`];

  const repository = [
    '-v',
    `${name}-repo:/repo`,
    '-e',
    'HOME=/tmp',
    '-e',
    'RESTIC_REPOSITORY=/repo',
    '-e',
    'RESTIC_PASSWORD=fixture-only',
  ];

  const command = ['docker', 'run', '--rm', '--name', `${name}-command`];

  const startNixie = async (container: string, data: readonly string[]) => {
    await runChecked([
      'docker',
      'run',
      '-d',
      '--name',
      container,
      ...locked,
      ...key,
      ...files,
      ...data,
      nixieImage,
      'start',
    ]);

    await waitFor(
      async () => {
        const logs = await run(['docker', 'logs', container]);

        expect(logs.stdout).toContain('"event":"nixie.running"');
      },
      { timeoutMs: 60_000 },
    );
  };

  await runChecked([
    ...command,
    '--user',
    '0',
    '--entrypoint',
    '/bin/sh',
    ...live,
    '-v',
    `${name}-key:/key`,
    '-v',
    `${name}-repo:/repo`,
    '-v',
    `${name}-restore:/restore`,
    nixieImage,
    '-ec',
    `head -c 32 /dev/urandom > /key/nixie-root-key
mkdir /data/files
chown -R 10001:10001 /data /key /repo /restore`,
  ]);

  await runChecked([...command, ...locked, ...key, ...files, ...live, nixieImage, 'install']);

  return {
    name,
    startNixie,

    runInVolume: (commands: string) =>
      runChecked([
        ...command,
        ...locked,
        ...live,
        '--entrypoint',
        '/bin/sh',
        nixieImage,
        '-ec',
        commands,
      ]),

    // the pod's two containers, in the order that Kubernetes runs them
    runCopy: () =>
      run([...command, ...locked, ...live, ...script, nixieImage, '/opt/backup.sh', 'copy']),
    runUpload: () =>
      run([
        ...command,
        ...locked,
        ...repository,
        '--mount',
        `type=volume,src=${name}-data,dst=/data/outgoing,volume-subpath=outgoing`,
        ...script,
        image,
        '/opt/backup.sh',
        'upload',
      ]),
    runRestic: (...args: readonly string[]) =>
      runChecked([
        ...command,
        ...locked,
        ...repository,
        '-v',
        `${name}-restore:/restore`,
        '--entrypoint',
        'restic',
        image,
        ...args,
      ]),
    runRestore: () =>
      runChecked([
        ...command,
        ...locked,
        ...key,
        ...files,
        '-v',
        `${name}-restore:/restore`,
        '-e',
        'NIXIE_DATA_PATH=/restore/data/nixie.db',
        '-e',
        'NIXIE_FILES_DIR=/restore/data/files',
        '--entrypoint',
        '/bin/sh',
        nixieImage,
        '-ec',
        'mkdir /restore/data; nixie restore --from /restore/nixie --yes',
      ]),
    restored: [
      '-v',
      `${name}-restore:/restore`,
      '-e',
      'NIXIE_DATA_PATH=/restore/data/nixie.db',
      '-e',
      'NIXIE_FILES_DIR=/restore/data/files',
    ],
  };
}

test('it uploads a backup of the running nixie that a second nixie starts on', async () => {
  const ctx = await setupTest();

  await ctx.startNixie(`${ctx.name}-server`, ['-v', `${ctx.name}-data:/data`]);

  // what a failed upload leaves
  await ctx.runInVolume('mkdir -p /data/outgoing/nixie; echo old > /data/outgoing/nixie/nixie.db');

  await expect(ctx.runCopy()).resolves.toMatchObject({ exitCode: 0 });
  await expect(ctx.runUpload()).resolves.toMatchObject({ exitCode: 0 });

  const left = await ctx.runInVolume('ls -A /data/outgoing');

  expect(left.stdout).toBe('');

  await ctx.runRestic('restore', 'latest', '--host', 'nixie', '--target', '/restore/nixie');

  const restore = await ctx.runRestore();

  expect(restore.stdout).toContain('restored /restore/data/nixie.db from /restore/nixie');

  await ctx.startNixie(`${ctx.name}-restored`, ctx.restored);
});
