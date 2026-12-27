// The files service's backup script as its CronJob and restore Job run it, in the pinned backup
// image with a local restic repository; not R2, k3s, or the service starting on a restored volume.
// BACKUP_IMAGE names a local build of images/atc-gateway/backup to run in its place.
import { expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { createRunID } from '../../../scripts/src/test-utils/create-run-id.ts';
import { normalizeResticOutput } from '../../../scripts/src/test-utils/normalize-restic-output.ts';
import { pullPinnedImage } from '../../../scripts/src/test-utils/pull-pinned-image.ts';
import { readStackImage } from '../../../scripts/src/test-utils/read-stack-image.ts';
import { registerDockerCleanup } from '../../../scripts/src/test-utils/register-docker-cleanup.ts';
import { runBackupShell } from '../../../scripts/src/test-utils/run-backup-shell.ts';
import { runBackup } from '../../../scripts/src/test-utils/run-backup.ts';
import { runChecked } from '../../../scripts/src/test-utils/run-checked.ts';

// The image is the one the stack config pins for the gateway, nixie and the files service, unless
// BACKUP_IMAGE names a local build.
async function setupTest() {
  const name = `files-backup-${createRunID()}`;
  const tree = createTempDir('files-backup-').path;

  registerDockerCleanup({
    containers: [`${name}-backup`, `${name}-shell`, `${name}-setup`],
    volumes: [`${name}-state`, `${name}-repo`],
  });

  const pinned = await readStackImage(
    join(import.meta.dir, '../../../infra/Pulumi.prod.yaml'),
    'geoff-cloud:atcGateway',
    'backupImage',
  );

  const image = process.env['BACKUP_IMAGE'] ?? pinned;

  // a local build is held already, so the pull script pulls only the pin
  await pullPinnedImage(image);
  await mkdir(join(tree, 'seed'));
  await runChecked(['chmod', '-R', 'a+rwX', join(tree, 'seed')]);
  await runChecked(['chmod', '-R', 'a+rX', tree]);
  await runChecked(['docker', 'volume', 'create', `${name}-state`]);
  await runChecked(['docker', 'volume', 'create', `${name}-repo`]);

  await runChecked([
    'docker',
    'run',
    '--rm',
    '--name',
    `${name}-setup`,
    '--user',
    '0',
    '--entrypoint',
    '/bin/sh',
    '-v',
    `${name}-state:/s`,
    '-v',
    `${name}-repo:/r`,
    image,
    '-c',
    'chown 65532:65532 /s /r',
  ]);

  // the script under test, mounted as the pod mounts it
  const scriptMount = `${join(import.meta.dir, 'backup.sh')}:/opt/files-backup/backup.sh:ro`;

  return {
    name,
    image,

    // the options of a backup shell that runs the script under test itself
    scriptOptions: ['-e', 'STATE_DIR=/state', '-v', scriptMount],

    // the script as the pods run it, with the image's /bin/sh, in the mode given
    runScript: (mode: string, ...options: readonly string[]) =>
      runBackup(
        name,
        image,
        '--entrypoint',
        '/bin/sh',
        ...options,
        '-v',
        scriptMount,
        '/opt/files-backup/backup.sh',
        mode,
      ),

    // a shell in the backup image, which fails the test when the script fails
    runShell: (shellScript: string, ...options: readonly string[]) =>
      runBackupShell({ name, image, tree, script: shellScript, options, runCommand: runChecked }),
  };
}

test('it backs up the metadata copy and the files and leaves the rest out', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`sqlite3 /state/files.db "CREATE TABLE uploads (id TEXT PRIMARY KEY); INSERT INTO uploads VALUES ('AAAAAAAAAAAAAAAAAAAAAA');"
mkdir /state/files /state/incoming
echo 'a screenshot' > /state/files/AAAAAAAAAAAAAAAAAAAAAA
echo 'half written' > /state/incoming/BBBBBBBBBBBBBBBBBBBBBB
`);

  const result = await ctx.runScript('backup');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `created restic repository ID at /repo

Please note that knowledge of your password is required to access
the repository. Losing your password means that your data is
irrecoverably lost.
no parent snapshot found, will read all files

Files:           2 new,     0 changed,     0 unmodified
Dirs:            1 new,     0 changed,     0 unmodified
Added to the repository: SIZE (SIZE stored)

processed 2 files, SIZE in T
snapshot ID saved
Applying Policy: keep 7 daily, 4 weekly snapshots
keep 1 snapshots:
ID        Time                 Host        Tags        Reasons          Paths                   Size
----------------------------------------------------------------------------------------------------------
ID  NOW  files       files       daily snapshot   /state/files            SIZE
                                                       weekly snapshot  /state/files-backup.db
----------------------------------------------------------------------------------------------------------
1 snapshots
\n`,
    stderr: '',
  });

  const snapshot = await ctx.runShell(`restic ls --tag files --host files latest | tail -n +2
restic dump latest /files-backup.db > /tmp/copy.db && sqlite3 /tmp/copy.db 'SELECT id FROM uploads'
ls /state
`);

  expect(snapshot).toStrictEqual({
    exitCode: 0,
    stdout: `/files
/files/AAAAAAAAAAAAAAAAAAAAAA
/files-backup.db
AAAAAAAAAAAAAAAAAAAAAA
files
files.db
incoming\n`,
    stderr: '',
  });
});

// A writer holds files.db open in WAL mode, as the service does, and its last row is still in the
// WAL when the backup runs. The backup runs inside the same container as the writer, so the writer
// stays open; the case reads the row back from the snapshot.
test('it backs up the rows in a live writers wal', async () => {
  const ctx = await setupTest();

  const result = await ctx.runShell(
    `sqlite3 /state/files.db 'PRAGMA journal_mode=WAL; CREATE TABLE uploads (id TEXT PRIMARY KEY);' > /dev/null
{
  echo "INSERT INTO uploads VALUES ('CCCCCCCCCCCCCCCCCCCCCC');"
  sleep 60
} | sqlite3 /state/files.db > /dev/null &
writer=$!
timeout 10 sh -c 'until [ "$(sqlite3 /state/files.db "SELECT count(*) FROM uploads" 2> /dev/null)" = 1 ]; do :; done' || exit 1
[ -s /state/files.db-wal ] && echo "wal before: present"
/bin/sh /opt/files-backup/backup.sh backup > /dev/null
kill "$writer"
restic dump latest /files-backup.db > /tmp/copy.db
sqlite3 /tmp/copy.db 'SELECT id FROM uploads'
`,
    ...ctx.scriptOptions,
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `wal before: present
CCCCCCCCCCCCCCCCCCCCCC\n`,
    stderr: expect.toBeString(),
  });
});

test('it stops before restic without files db', async () => {
  const ctx = await setupTest();
  const result = await ctx.runScript('backup');

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: 'no files.db in /state\n' });

  const repository = await ctx.runShell('ls -A /repo\n');

  expect(repository).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

// The service wrote one upload after the backup's metadata copy, and left a WAL beside its
// database; the restore brings back the snapshot's file and row, drops the WAL, and removes the
// later file, which no restored row lists.
test('it restores the files and the metadata and removes a file without a row', async () => {
  const ctx = await setupTest();

  await ctx.runShell(
    `sqlite3 /state/files.db "CREATE TABLE uploads (id TEXT PRIMARY KEY); INSERT INTO uploads VALUES ('AAAAAAAAAAAAAAAAAAAAAA');"
mkdir /state/files
echo 'a screenshot' > /state/files/AAAAAAAAAAAAAAAAAAAAAA
/bin/sh /opt/files-backup/backup.sh backup > /dev/null
rm /state/files/AAAAAAAAAAAAAAAAAAAAAA
sqlite3 /state/files.db "DELETE FROM uploads; INSERT INTO uploads VALUES ('DDDDDDDDDDDDDDDDDDDDDD');"
echo 'a later upload' > /state/files/DDDDDDDDDDDDDDDDDDDDDD
echo 'stale wal' > /state/files.db-wal
`,
    ...ctx.scriptOptions,
  );

  const result = await ctx.runScript('restore');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `restoring snapshot ID of [/state/files-backup.db /state/files] at NOW +0000 UTC by @files to /tmp/tmp.X
Summary: Restored 1 files/dirs (SIZE) in T
restoring snapshot ID of [/state/files-backup.db /state/files] at NOW +0000 UTC by @files to /state
Summary: Restored 2 files/dirs (SIZE) in T
restored files.db: integrity_check ok, 1 uploads, 1 files without a row removed\n`,
    stderr: '',
  });

  const state = await ctx.runShell(`ls -A /state /state/files
cat /state/files/AAAAAAAAAAAAAAAAAAAAAA
sqlite3 /state/files.db 'SELECT id FROM uploads'
`);

  expect(state).toStrictEqual({
    exitCode: 0,
    stdout: `/state:
.files-backup.lock
files
files.db

/state/files:
AAAAAAAAAAAAAAAAAAAAAA
a screenshot
AAAAAAAAAAAAAAAAAAAAAA\n`,
    stderr: '',
  });
});

// A snapshot whose metadata copy is not a database: the restore stops before it touches the state.
test('it stops a restore before any change when the metadata copy fails its check', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`restic init > /dev/null
mkdir -p /tmp/snap/files
echo 'not a database' > /tmp/snap/files-backup.db
(cd /tmp/snap && restic backup --tag files --host files files-backup.db files > /dev/null)
sqlite3 /state/files.db "CREATE TABLE uploads (id TEXT PRIMARY KEY); INSERT INTO uploads VALUES ('LIVELIVELIVELIVELIVELI');"
`);

  const result = await ctx.runScript('restore');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 1,
    stdout: `restoring snapshot ID of [/tmp/snap/files-backup.db /tmp/snap/files] at NOW +0000 UTC by @files to /tmp/tmp.X
Summary: Restored 1 files/dirs (SIZE) in T\n`,
    stderr: `Error: in prepare, file is not a database (26)
the restored files-backup.db failed the integrity check\n`,
  });

  const state = await ctx.runShell(`ls -A /state
sqlite3 /state/files.db 'SELECT id FROM uploads'
`);

  expect(state).toStrictEqual({
    exitCode: 0,
    stdout: `.files-backup.lock
files.db
LIVELIVELIVELIVELIVELI\n`,
    stderr: '',
  });
});

// Another job holds the lock, as a manual job does beside the CronJob's run: the backup stops
// before it makes or removes a metadata copy, and saves no snapshot.
test('it refuses a backup while another job holds the lock', async () => {
  const ctx = await setupTest();

  const result = await ctx.runShell(
    `sqlite3 /state/files.db "CREATE TABLE uploads (id TEXT PRIMARY KEY);"
echo 'the other job' > /state/files-backup.db
exec 8> /state/.files-backup.lock
flock -n 8
status=0
/bin/sh /opt/files-backup/backup.sh backup || status=$?
echo "status $status"
cat /state/files-backup.db
ls -A /repo
`,
    ...ctx.scriptOptions,
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `status 1
the other job\n`,
    stderr: 'another files-backup job holds /state/.files-backup.lock\n',
  });
});

// Two snapshots, the later with another upload: SNAPSHOT names the earlier, and the restore brings
// back that snapshot's metadata and files, not the latest one's. The later snapshot comes from
// restic directly, since the script's retention keeps one snapshot a day.
test('it restores the snapshot that snapshot names rather than the latest', async () => {
  const ctx = await setupTest();

  const first = await ctx.runShell(
    `sqlite3 /state/files.db "CREATE TABLE uploads (id TEXT PRIMARY KEY); INSERT INTO uploads VALUES ('EEEEEEEEEEEEEEEEEEEEEE');"
mkdir /state/files
echo 'the first upload' > /state/files/EEEEEEEEEEEEEEEEEEEEEE
/bin/sh /opt/files-backup/backup.sh backup > /dev/null
restic snapshots --json --tag files --host files latest | sed -n 's/.*[{,]"id":"\\([0-9a-f]\\{64\\}\\)".*/\\1/p'
sqlite3 /state/files.db "INSERT INTO uploads VALUES ('FFFFFFFFFFFFFFFFFFFFFF');"
echo 'the second upload' > /state/files/FFFFFFFFFFFFFFFFFFFFFF
sqlite3 /state/files.db ".backup '/state/files-backup.db'"
(cd /state && restic backup --tag files --host files files-backup.db files > /dev/null)
rm /state/files-backup.db
`,
    ...ctx.scriptOptions,
  );

  const result = await ctx.runScript('restore', '-e', `SNAPSHOT=${first.stdout.trimEnd()}`);

  expect({
    ...result,
    stdout: result.stdout.trimEnd().split('\n').at(-1),
  }).toStrictEqual({
    exitCode: 0,
    stdout: 'restored files.db: integrity_check ok, 1 uploads, 1 files without a row removed',
    stderr: '',
  });

  const state = await ctx.runShell(`ls /state/files
cat /state/files/EEEEEEEEEEEEEEEEEEEEEE
sqlite3 /state/files.db 'SELECT id FROM uploads'
`);

  expect(state).toStrictEqual({
    exitCode: 0,
    stdout: `EEEEEEEEEEEEEEEEEEEEEE
the first upload
EEEEEEEEEEEEEEEEEEEEEE\n`,
    stderr: '',
  });
});

// The state volume is a small tmpfs with too little room left for the snapshot's metadata copy: the
// restore stops at the staging copy, before it changes the live database or the files. A tmpfs
// volume empties when no container mounts it, so the setup, the restore and the check share one.
test('it stops a restore before any change when the metadata does not fit on the volume', async () => {
  const ctx = await setupTest();

  await runChecked(['docker', 'volume', 'rm', `${ctx.name}-state`]);

  await runChecked([
    'docker',
    'volume',
    'create',
    '--driver',
    'local',
    '--opt',
    'type=tmpfs',
    '--opt',
    'device=tmpfs',
    '--opt',
    'o=size=1m,uid=65532,gid=65532',
    `${ctx.name}-state`,
  ]);

  const result = await ctx.runShell(
    `restic init > /dev/null
mkdir -p /tmp/snap/files
sqlite3 /tmp/snap/files-backup.db "CREATE TABLE uploads (id TEXT PRIMARY KEY, pad BLOB); INSERT INTO uploads VALUES ('GGGGGGGGGGGGGGGGGGGGGG', zeroblob(600000));"
(cd /tmp/snap && restic backup --tag files --host files files-backup.db files > /dev/null)
sqlite3 /state/files.db "CREATE TABLE uploads (id TEXT PRIMARY KEY); INSERT INTO uploads VALUES ('LIVELIVELIVELIVELIVELI');"
mkdir /state/files
echo 'a live upload' > /state/files/LIVELIVELIVELIVELIVELI
dd if=/dev/zero of=/state/filler bs=1k count=700 2> /dev/null
status=0
/bin/sh /opt/files-backup/backup.sh restore > /dev/null 2> /tmp/err || status=$?
echo "status $status"
cat /tmp/err
ls -A /state /state/files
sqlite3 /state/files.db 'SELECT id FROM uploads'
`,
    ...ctx.scriptOptions,
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `status 1
cp: write error: No space left on device
cannot stage files.db in /state
/state:
.files-backup.lock
files
files.db
filler

/state/files:
LIVELIVELIVELIVELIVELI
LIVELIVELIVELIVELIVELI\n`,
    stderr: expect.toBeString(),
  });
});

test('it lists the snapshots in ls mode', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`restic init > /dev/null
mkdir -p /tmp/snap/files
sqlite3 /tmp/snap/files-backup.db 'CREATE TABLE uploads (id TEXT PRIMARY KEY);'
(cd /tmp/snap && restic backup --tag files --host files --time '2020-01-02 03:04:05' files-backup.db files > /dev/null)
`);

  const result = await ctx.runScript('ls');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `ID        Time                 Host        Tags        Paths                      Size
--------------------------------------------------------------------------------------------
ID  2020-01-02 03:04:05  files       files       /tmp/snap/files            SIZE
                                                       /tmp/snap/files-backup.db
--------------------------------------------------------------------------------------------
1 snapshots\n`,
    stderr: '',
  });
});

test('it prints the usage for an unknown mode', async () => {
  const ctx = await setupTest();
  const result = await ctx.runScript('prune');

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: files-backup backup|restore|ls\n',
  });
});
