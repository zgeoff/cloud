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
    containers: [
      `${name}-server`,
      `${name}-restored`,
      `${name}-command`,
      `${name}-first`,
      `${name}-second`,
    ],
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

  // each file's checksum, size and path; the assignment fails the script when a checksum fails,
  // where a pipe would report only sort's status
  const listFiles = (volume: readonly string[], folder: string) =>
    runChecked([
      ...command,
      ...locked,
      ...volume,
      '--entrypoint',
      '/bin/sh',
      nixieImage,
      '-ec',
      `cd ${folder}
sums=$(find . -type f -exec cksum {} +)
test -n "$sums"
printf '%s\\n' "$sums" | sort -k 3`,
    ]);

  // one of the two containers of a backup pod, which share the pod's name as their hostname
  const inPod = (pod: string) => [
    'docker',
    'run',
    '--rm',
    '--name',
    `${name}-${pod}`,
    '--hostname',
    pod,
  ];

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
    runCopy: (pod: string) =>
      run([
        ...inPod(pod),
        ...locked,
        ...live,
        ...files,

        // a test can put a stand-in for nixie's program in the volume
        '-e',
        'PATH=/data/bin:/usr/local/bin:/usr/bin:/bin',
        ...script,
        nixieImage,
        '/opt/backup.sh',
        'copy',
      ]),
    runUpload: (pod: string, password = 'fixture-only') =>
      run([
        ...inPod(pod),
        ...locked,
        ...repository,
        '-e',
        `RESTIC_PASSWORD=${password}`,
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
    listCopy: (pod: string) => listFiles(live, `/data/outgoing/${pod}/nixie`),
    listRestored: (folder: string) => listFiles(['-v', `${name}-restore:/restore`], folder),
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
        `mkdir /restore/data
nixie restore --from /restore/nixie --yes`,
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

test('it uploads a backup, which a second nixie starts on once restored', async () => {
  const ctx = await setupTest();

  await ctx.startNixie(`${ctx.name}-server`, ['-v', `${ctx.name}-data:/data`]);

  await ctx.runInVolume(`mkdir -p /data/outgoing/killed
touch -d '2 days ago' /data/outgoing/killed`);

  const copy = await ctx.runCopy('first');

  // only nixie's web API saves an attachment, so a file in the copy's files folder stands for one;
  // nixie's restore leaves out a file that its store doesn't keep
  await ctx.runInVolume(`mkdir -p /data/outgoing/first/nixie/files
echo 'a photo' > /data/outgoing/first/nixie/files/photo`);

  const copied = await ctx.listCopy('first');
  const upload = await ctx.runUpload('first');
  const left = await ctx.runInVolume('ls -A /data/outgoing');

  await ctx.runRestic('restore', 'latest', '--host', 'nixie', '--target', '/restore/nixie');

  const uploaded = await ctx.listRestored('/restore/nixie');
  const restored = await ctx.runRestore();

  await ctx.startNixie(`${ctx.name}-restored`, ctx.restored);

  expect([
    copy.exitCode,
    upload.exitCode,
    left.stdout,
    uploaded.stdout,
    restored.stdout,
  ]).toStrictEqual([
    0,
    0,
    '',
    copied.stdout,
    expect.toInclude('\nrestored /restore/data/nixie.db from /restore/nixie;'),
  ]);
});

test('it copies the store itself while nixie is stopped', async () => {
  const ctx = await setupTest();
  const copy = await ctx.runCopy('first');
  const files = await ctx.runInVolume('ls /data/outgoing/first/nixie/*.db');

  expect([copy.exitCode, copy.stderr, copy.stdout, files.stdout]).toStrictEqual([
    0,
    '',
    expect.toStartWith('backed up /data/nixie.db into /data/outgoing/first/nixie;'),
    '/data/outgoing/first/nixie/keys.db\n/data/outgoing/first/nixie/nixie.db\n',
  ]);
});

test('it restores the records of a backup taken while nixie is stopped', async () => {
  const ctx = await setupTest();

  const server = `${ctx.name}-server`;
  const restored = `${ctx.name}-restored`;

  await ctx.startNixie(server, ['-v', `${ctx.name}-data:/data`]);

  await runChecked([
    'docker',
    'exec',
    server,
    'nixie',
    'places',
    'mark-known',
    'home',
    '--name',
    'Home',
  ]);

  const kept = await runChecked(['docker', 'exec', server, 'nixie', 'places', 'list']);

  await runChecked(['docker', 'stop', server]);

  const copy = await ctx.runCopy('first');
  const upload = await ctx.runUpload('first');

  await ctx.runRestic('restore', 'latest', '--host', 'nixie', '--target', '/restore/nixie');
  await ctx.runRestore();
  await ctx.startNixie(restored, ctx.restored);

  const places = await runChecked(['docker', 'exec', restored, 'nixie', 'places', 'list']);

  expect([copy.exitCode, upload.exitCode, kept.stdout, places.stdout]).toStrictEqual([
    0,
    0,
    expect.toInclude('"name":"Home"'),
    kept.stdout,
  ]);
});

test('it uploads two overlapping backups whole, each from a folder of its own', async () => {
  const ctx = await setupTest();

  await ctx.startNixie(`${ctx.name}-server`, ['-v', `${ctx.name}-data:/data`]);
  await ctx.runCopy('first');
  await ctx.runUpload('first');

  // both copies exist at once, then both uploads prune the one repository at once
  const copies = await Promise.all([ctx.runCopy('first'), ctx.runCopy('second')]);

  // a file of its own in each copy, so each snapshot shows which copy it holds
  await ctx.runInVolume(`mkdir -p /data/outgoing/first/nixie/files /data/outgoing/second/nixie/files
echo first > /data/outgoing/first/nixie/files/first
echo second > /data/outgoing/second/nixie/files/second`);

  const first = await ctx.listCopy('first');
  const second = await ctx.listCopy('second');
  const uploads = await Promise.all([ctx.runUpload('first'), ctx.runUpload('second')]);
  const left = await ctx.runInVolume('ls -A /data/outgoing');

  // restic records the folder each pod backed up, so each pod's latest snapshot is its own upload
  await ctx.runRestic(
    'restore',
    'latest',
    '--path',
    '/data/outgoing/first/nixie',
    '--target',
    '/restore/first',
  );

  await ctx.runRestic(
    'restore',
    'latest',
    '--path',
    '/data/outgoing/second/nixie',
    '--target',
    '/restore/nixie',
  );

  const firstUploaded = await ctx.listRestored('/restore/first');
  const secondUploaded = await ctx.listRestored('/restore/nixie');
  const check = await ctx.runRestore();

  expect([
    ...[...copies, ...uploads].map((result) => result.exitCode),
    left.stdout,
    firstUploaded.stdout,
    secondUploaded.stdout,
    check.stdout,
  ]).toStrictEqual([
    0,
    0,
    0,
    0,
    '',
    first.stdout,
    second.stdout,
    expect.toInclude('\nrestored /restore/data/nixie.db from /restore/nixie;'),
  ]);
});

test('it removes its own copy, and no other, when the upload fails', async () => {
  const ctx = await setupTest();

  await ctx.startNixie(`${ctx.name}-server`, ['-v', `${ctx.name}-data:/data`]);
  await ctx.runCopy('first');
  await ctx.runUpload('first');
  await ctx.runCopy('first');
  await ctx.runCopy('second');

  const upload = await ctx.runUpload('first', 'wrong');
  const left = await ctx.runInVolume('ls -A /data/outgoing');

  expect(upload.exitCode).not.toBe(0);
  expect(left.stdout).toBe('second\n');
});

// Three, because restic also keeps the oldest backup of a young repository. Without the two days,
// the hourly rule would drop the middle one, which may be the last one before a bad update.
test('it keeps every backup taken within the same hour', async () => {
  const ctx = await setupTest();

  await ctx.startNixie(`${ctx.name}-server`, ['-v', `${ctx.name}-data:/data`]);
  await ctx.runCopy('first');
  await ctx.runUpload('first');
  await ctx.runCopy('second');
  await ctx.runUpload('second');
  await ctx.runCopy('first');
  await ctx.runUpload('first');

  const listed = await ctx.runRestic('snapshots', '--json');

  expect(JSON.parse(listed.stdout)).toHaveLength(3);
});

// The three old backups share an hour. The rules keep its last one, and restic keeps the oldest
// backup of a young repository.
test('it deletes the older backups outside the retention rules after a whole backup', async () => {
  const ctx = await setupTest();

  await ctx.startNixie(`${ctx.name}-server`, ['-v', `${ctx.name}-data:/data`]);
  await ctx.runRestic('init');
  await ctx.runRestic('backup', '--host', 'nixie', '--time', '2020-01-01 10:00:00', '/restore');
  await ctx.runRestic('backup', '--host', 'nixie', '--time', '2020-01-01 10:10:00', '/restore');
  await ctx.runRestic('backup', '--host', 'nixie', '--time', '2020-01-01 10:20:00', '/restore');
  await ctx.runCopy('first');
  await ctx.runUpload('first');

  const listed = await ctx.runRestic('snapshots', '--json');

  expect(JSON.parse(listed.stdout)).toMatchObject([
    { time: '2020-01-01T10:00:00Z' },
    { time: '2020-01-01T10:20:00Z' },
    { paths: ['/data/outgoing/first/nixie'] },
  ]);
});

test('it uploads a backup that lacks attachments, and deletes no older one', async () => {
  const ctx = await setupTest();

  await ctx.startNixie(`${ctx.name}-server`, ['-v', `${ctx.name}-data:/data`]);

  // Only nixie's web API saves an attachment, so none can go missing here. This stand-in makes the
  // real backup, then prints what nixie prints for a missing one, as in
  // https://github.com/zgeoff/nixie/pull/3068.
  await ctx.runInVolume(`mkdir /data/bin
cat > /data/bin/nixie << 'EOF'
#!/bin/sh
/usr/local/bin/nixie "$@" || exit
echo 'warning: this backup is not whole: it lacks 1 of the 5 files that nixie keeps, because the folder that NIXIE_FILES_DIR names has no complete copy of them; copy them back from the files folder of an older backup, then back up again'
echo 'missing 7c1e9d52-0a4b-4f7e-9c55-2f1b8f3f6f10, image/png, uploaded 2026-03-04'
EOF
chmod +x /data/bin/nixie`);

  await ctx.runRestic('init');
  await ctx.runRestic('backup', '--host', 'nixie', '--time', '2020-01-01 10:00:00', '/restore');
  await ctx.runRestic('backup', '--host', 'nixie', '--time', '2020-01-01 10:10:00', '/restore');
  await ctx.runRestic('backup', '--host', 'nixie', '--time', '2020-01-01 10:20:00', '/restore');

  const copy = await ctx.runCopy('first');
  const copied = await ctx.listCopy('first');
  const upload = await ctx.runUpload('first');
  const left = await ctx.runInVolume('ls -A /data/outgoing');
  const listed = await ctx.runRestic('snapshots', '--json');

  await ctx.runRestic('restore', 'latest', '--host', 'nixie', '--target', '/restore/nixie');

  const uploaded = await ctx.listRestored('/restore/nixie');

  expect(JSON.parse(listed.stdout)).toMatchObject([
    { time: '2020-01-01T10:00:00Z' },
    { time: '2020-01-01T10:10:00Z' },
    { time: '2020-01-01T10:20:00Z' },
    { paths: ['/data/outgoing/first/nixie'] },
  ]);

  expect([
    copy.exitCode,
    copy.stdout,
    upload.exitCode,
    upload.stdout,
    left.stdout,
    uploaded.stdout,
  ]).toStrictEqual([
    0,
    expect.toInclude(
      '\nmissing 7c1e9d52-0a4b-4f7e-9c55-2f1b8f3f6f10, image/png, uploaded 2026-03-04\n',
    ),
    0,
    expect.toInclude('\nkept every older backup: '),
    '',
    copied.stdout,
  ]);
});
