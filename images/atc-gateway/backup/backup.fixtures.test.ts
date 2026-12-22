// The backup script as the backup CronJob and the restore Job run it; not R2 or k3s. The whole
// backup, wipe and restore of a running gateway is the journey in scripts/e2e/. Run it through
// images/atc-gateway/run-fixture-tests.sh.
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { z } from 'zod';
import { createRunID } from '../../../scripts/src/test-utils/create-run-id.ts';
import { normalizeResticOutput } from '../../../scripts/src/test-utils/normalize-restic-output.ts';
import { readRequiredEnv } from '../../../scripts/src/test-utils/read-required-env.ts';
import { readVersionPin } from '../../../scripts/src/test-utils/read-version-pin.ts';
import { registerDockerCleanup } from '../../../scripts/src/test-utils/register-docker-cleanup.ts';
import { runBackupShell } from '../../../scripts/src/test-utils/run-backup-shell.ts';
import { runBackup } from '../../../scripts/src/test-utils/run-backup.ts';
import { runChecked } from '../../../scripts/src/test-utils/run-checked.ts';

// A seed directory the backup shell reads at /seed, and a state volume and a restic repository
// volume owned by the nonroot uid, as fsGroup 65532 leaves the pod's new volume. The pinned restic
// image does the chown.
async function setupTest() {
  const script = 'scripts/src/test-utils/shell/with-fixture-images.sh';
  const image = readRequiredEnv('FIXTURE_BACKUP_IMAGE', script);
  const name = `atc-gw-backup-script-${readRequiredEnv('FIXTURE_RUN', script)}-${createRunID()}`;
  const tree = createTempDir('atc-gw-backup-script-').path;

  const resticImage = await readVersionPin(
    join(import.meta.dir, '../versions.env'),
    'RESTIC_IMAGE',
  );

  registerDockerCleanup({
    containers: [`${name}-backup`, `${name}-shell`, `${name}-setup`],
    volumes: [`${name}-state`, `${name}-repo`],
  });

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
    resticImage,
    '-c',
    'chown 65532:65532 /s /r',
  ]);

  return {
    tree,
    name,
    image,

    // runs a script in the backup shell, fails the test on a failed one, and returns its stdout
    runShell: async (shellScript: string) => {
      const result = await runBackupShell({ name, image, tree, script: shellScript });

      if (result.exitCode !== 0) {
        throw new Error(
          `the backup shell exited ${result.exitCode}:\n${result.stdout}${result.stderr}`,
        );
      }

      return result.stdout;
    },

    // a database whose index holds a key its table does not (row0010 rewritten as row0019), so
    // sqlite3 .backup copies its pages whole and only the integrity check on the copy fails
    writeCorruptDatabase: async (path: string) => {
      const db = new Database(path);

      db.run('PRAGMA page_size=4096');
      db.run('CREATE TABLE t (x TEXT)');
      db.run('CREATE INDEX t_x ON t (x)');

      const insert = db.query('INSERT INTO t VALUES (?)');

      for (let row = 0; row < 50; row += 1) {
        insert.run(`row${String(row).padStart(4, '0')}`);
      }

      insert.finalize();
      db.close();

      const data = await readFile(path);

      const indexKey = data.lastIndexOf('row0010');

      data.write('9', indexKey + 6);

      await writeFile(path, data, { mode: 0o644 });
    },
  };
}

// grouped by host and tags, retention keeps the newest of the seeded day (old-c) and the oldest
// (old-a) and forgets old-b; by path, restic's default, each would keep itself. The new snapshot's
// time is the wall clock's, so the case bounds it by clock reads, then masks it.
test('it groups the gateway snapshots across source paths when a backup prunes', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`restic init -q
for s in a:10 b:11 c:12; do
  d="/tmp/old-\${s%%:*}"
  mkdir -p "$d" && echo old > "$d/gateway.db"
  (cd "$d" && restic backup -q --tag atc-gateway --host atc-gateway --time "2020-01-06 \${s#*:}:00:00" .)
done
sqlite3 /state/gateway.db 'CREATE TABLE fixture (x); INSERT INTO fixture VALUES (1);'
`);

  const before = Math.floor(Date.now() / 1000);

  const backup = await runBackup(ctx.name, ctx.image, 'backup');

  const after = Math.floor(Date.now() / 1000);

  expect({ ...backup, stdout: normalizeResticOutput(backup.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `no parent snapshot found, will read all files

Files:           1 new,     0 changed,     0 unmodified
Dirs:            0 new,     0 changed,     0 unmodified
Added to the repository: SIZE (SIZE stored)

processed 1 files, SIZE in T
snapshot ID saved
Applying Policy: keep 7 daily, 4 weekly snapshots
keep 3 snapshots:
ID        Time                 Host         Tags         Reasons                 Paths                    Size
-------------------------------------------------------------------------------------------------------------------
ID  2020-01-06 10:00:00  atc-gateway  atc-gateway  oldest daily snapshot   /tmp/old-a               SIZE
                                                         oldest weekly snapshot
ID  2020-01-06 12:00:00  atc-gateway  atc-gateway  daily snapshot          /tmp/old-c               SIZE
                                                         weekly snapshot
ID  NOW  atc-gateway  atc-gateway  daily snapshot          /tmp/atc-gateway-backup  SIZE
                                                         weekly snapshot
-------------------------------------------------------------------------------------------------------------------
3 snapshots

remove 1 snapshots:
ID        Time                 Host         Tags         Paths       Size
-------------------------------------------------------------------------
ID  2020-01-06 11:00:00  atc-gateway  atc-gateway  /tmp/old-b  SIZE
-------------------------------------------------------------------------
1 snapshots

[T] 100.00%  1 / 1 files deleted
1 snapshots have been removed, running prune
loading indexes...
loading all snapshots...
finding data that is still in use for 3 snapshots
[T] 100.00%  3 / 3 snapshots
searching used packs...
collecting packs for deletion and repacking
[T] 100.00%  6 / 6 packs processed

to repack:             0 blobs / SIZE
this removes:          0 blobs / SIZE
to delete:             1 blobs / SIZE
total prune:           1 blobs / SIZE
remaining:             5 blobs / SIZE
unused size after prune: SIZE (0.00% of remaining size)

rebuilding index
[T] 100.00%  4 / 4 indexes processed
[T] 100.00%  4 / 4 old indexes deleted
removing 1 old packs
[T] 100.00%  1 / 1 files deleted
done\n`,
    stderr: '',
  });

  const listing = await ctx.runShell('restic snapshots --json\n');

  const texts = z.array(z.string());
  const schema = z.object({ paths: texts, tags: texts, hostname: z.string(), time: z.string() });
  const parsed: unknown = JSON.parse(listing);

  const snapshots = z
    .array(schema)
    .parse(parsed)
    .toSorted((left, right) => (left.paths.join(',') < right.paths.join(',') ? -1 : 1));

  expect(snapshots).toStrictEqual([
    {
      hostname: 'atc-gateway',
      paths: ['/tmp/atc-gateway-backup'],
      tags: ['atc-gateway'],
      time: expect.toSatisfy((time: string) => {
        const seconds = Date.parse(time.replace(/\.[0-9]+/u, '')) / 1000;

        return seconds >= before && seconds <= after;
      }),
    },
    {
      hostname: 'atc-gateway',
      paths: ['/tmp/old-a'],
      tags: ['atc-gateway'],
      time: '2020-01-06T10:00:00Z',
    },
    {
      hostname: 'atc-gateway',
      paths: ['/tmp/old-c'],
      tags: ['atc-gateway'],
      time: '2020-01-06T12:00:00Z',
    },
  ]);
});

// The other tool's snapshot is older than every gateway snapshot and on the same fixed day, so it
// would be forgotten if retention did not filter by the gateway's host and tag.
test('it leaves another tools snapshot alone when a backup prunes', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`restic init -q
for s in a:10 b:11; do
  d="/tmp/old-\${s%%:*}"
  mkdir -p "$d" && echo old > "$d/gateway.db"
  (cd "$d" && restic backup -q --tag atc-gateway --host atc-gateway --time "2020-01-06 \${s#*:}:00:00" .)
done
mkdir -p /tmp/other && echo other > /tmp/other/f
(cd /tmp/other && restic backup -q --tag other --host other --time "2020-01-06 09:00:00" .)
sqlite3 /state/gateway.db 'CREATE TABLE fixture (x); INSERT INTO fixture VALUES (1);'
`);

  const otherListing = await ctx.runShell('restic snapshots --json --tag other\n');

  const otherBefore = z.array(z.unknown()).parse(JSON.parse(otherListing));

  expect(otherBefore).toBeArrayOfSize(1);

  const backup = await runBackup(ctx.name, ctx.image, 'backup');

  expect({ ...backup, stdout: normalizeResticOutput(backup.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `no parent snapshot found, will read all files

Files:           1 new,     0 changed,     0 unmodified
Dirs:            0 new,     0 changed,     0 unmodified
Added to the repository: SIZE (SIZE stored)

processed 1 files, SIZE in T
snapshot ID saved
Applying Policy: keep 7 daily, 4 weekly snapshots
keep 3 snapshots:
ID        Time                 Host         Tags         Reasons                 Paths                    Size
-------------------------------------------------------------------------------------------------------------------
ID  2020-01-06 10:00:00  atc-gateway  atc-gateway  oldest daily snapshot   /tmp/old-a               SIZE
                                                         oldest weekly snapshot
ID  2020-01-06 11:00:00  atc-gateway  atc-gateway  daily snapshot          /tmp/old-b               SIZE
                                                         weekly snapshot
ID  NOW  atc-gateway  atc-gateway  daily snapshot          /tmp/atc-gateway-backup  SIZE
                                                         weekly snapshot
-------------------------------------------------------------------------------------------------------------------
3 snapshots
\n`,
    stderr: '',
  });

  const otherListingAfter = await ctx.runShell('restic snapshots --json --tag other\n');

  const otherAfter: unknown = JSON.parse(otherListingAfter);

  expect(otherAfter).toStrictEqual(otherBefore);
});

test('it rejects a run without a mode with its usage', async () => {
  const ctx = await setupTest();
  const result = await runBackup(ctx.name, ctx.image);

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: atc-gateway-backup backup|restore|ls\n',
  });
});

test('it rejects an unknown mode with its usage', async () => {
  const ctx = await setupTest();
  const result = await runBackup(ctx.name, ctx.image, 'prune');

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: atc-gateway-backup backup|restore|ls\n',
  });
});

test('it stops before restic when STATE DIR is unset', async () => {
  const ctx = await setupTest();

  const result = await run([
    'docker',
    'run',
    '--rm',
    '--name',
    `${ctx.name}-backup`,
    '--user',
    '65532:65532',
    '--security-opt',
    'no-new-privileges',
    '--cap-drop',
    'ALL',
    '-e',
    'HOME=/tmp',
    '--tmpfs',
    '/tmp',
    '-v',
    `${ctx.name}-repo:/repo`,
    '-e',
    'RESTIC_REPOSITORY=/repo',
    '-e',
    'RESTIC_PASSWORD=fixture-only',
    ctx.image,
    'backup',
  ]);

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: '/usr/local/bin/atc-gateway-backup: line 14: STATE_DIR: set STATE_DIR\n',
  });

  const repository = await ctx.runShell('ls -A /repo\n');

  expect(repository).toBe('');
});

test('it fails a backup of a state dir without databases', async () => {
  const ctx = await setupTest();

  await ctx.runShell('restic init -q; echo notes > /state/readme\n');

  const result = await runBackup(ctx.name, ctx.image, 'backup');

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: 'no databases in /state\n' });

  const snapshots = await ctx.runShell('restic snapshots --json\n');

  expect(snapshots).toBe('[]\n');
});

// the script's `grep -qx ok` fails without a message, and its work copies go with the container,
// so the case runs the entrypoint in the backup shell and reads the work folder: that places the
// stop at the integrity check, not at the copy or at restic.
test('it fails a backup whose copy fails the integrity check', async () => {
  const ctx = await setupTest();

  await ctx.writeCorruptDatabase(join(ctx.tree, 'seed/gateway.db'));

  await ctx.runShell(`restic init -q
cp /seed/gateway.db /state/gateway.db
sqlite3 /state/a.db 'CREATE TABLE a (x); INSERT INTO a VALUES (1);'
sqlite3 /state/zz.db 'CREATE TABLE z (x); INSERT INTO z VALUES (1);'
`);

  const seen = await ctx.runShell(`mkdir /tmp/seen
status=0
STATE_DIR=/state /usr/local/bin/atc-gateway-backup backup < /dev/null > /tmp/seen/out 2> /tmp/seen/err || status=$?
echo "$status" > /tmp/seen/status
ls -A /tmp/atc-gateway-backup > /tmp/seen/work-dir
sqlite3 /tmp/atc-gateway-backup/gateway.db 'PRAGMA integrity_check;' > /tmp/seen/integrity
cd /tmp/seen
for file in out err status work-dir integrity; do echo "== $file"; cat "$file"; done
`);

  expect(seen).toBe(`== out
== err
== status
1
== work-dir
a.db
gateway.db
== integrity
row 11 missing from index t_x
`);

  const snapshots = await ctx.runShell('restic snapshots --json\n');

  expect(snapshots).toBe('[]\n');
});

// The same index corruption, inside the latest gateway snapshot: the restore checks each database
// before it replaces anything, so the state keeps the database it had.
test('it fails a restore whose snapshot fails the integrity check and keeps the state', async () => {
  const ctx = await setupTest();

  await ctx.writeCorruptDatabase(join(ctx.tree, 'seed/gateway.db'));

  await ctx.runShell(`restic init -q
mkdir /tmp/snap && cp /seed/gateway.db /tmp/snap/gateway.db
(cd /tmp/snap && restic backup -q --tag atc-gateway --host atc-gateway --time "2020-01-06 10:00:00" .)
sqlite3 /state/gateway.db "CREATE TABLE f (v); INSERT INTO f VALUES ('current');"
`);

  const result = await runBackup(ctx.name, ctx.image, 'restore');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 1,
    stdout: `restoring snapshot ID of [/tmp/snap] at 2020-01-06 10:00:00 +0000 UTC by @atc-gateway to /tmp/tmp.X
Summary: Restored 1 files/dirs (SIZE) in T\n`,
    stderr: '',
  });

  const files = await ctx.runShell('ls -A /state\n');
  const rows = await ctx.runShell('sqlite3 /state/gateway.db "SELECT v FROM f"\n');

  expect(files).toBe('gateway.db\n');
  expect(rows).toBe('current\n');
});

test('it fails a restore of a snapshot without databases', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`restic init -q
mkdir /tmp/snap && echo notes > /tmp/snap/readme
(cd /tmp/snap && restic backup -q --tag atc-gateway --host atc-gateway --time "2020-01-06 10:00:00" .)
`);

  const result = await runBackup(ctx.name, ctx.image, 'restore');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 1,
    stdout: `restoring snapshot ID of [/tmp/snap] at 2020-01-06 10:00:00 +0000 UTC by @atc-gateway to /tmp/tmp.X
Summary: Restored 1 files/dirs (SIZE) in T\n`,
    stderr: 'snapshot holds no databases\n',
  });

  const state = await ctx.runShell('ls -A /state\n');

  expect(state).toBe('');
});

test('it fails a restore when the repository holds no gateway snapshot', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`restic init -q
mkdir /tmp/other && echo other > /tmp/other/gateway.db
(cd /tmp/other && restic backup -q --tag other --host other --time "2020-01-06 10:00:00" .)
`);

  const result = await runBackup(ctx.name, ctx.image, 'restore');

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'Fatal: failed to find snapshot: snapshot filter (Paths:[] Tags:[[atc-gateway]] Hosts:[atc-gateway]): no snapshot found\n',
  });
});

// ls lists the gateway's snapshots alone; each ID is random, so the case masks that column
test('it lists the gateway snapshots alone in ls mode', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`restic init -q
mkdir /tmp/a /tmp/other && echo a > /tmp/a/gateway.db && echo other > /tmp/other/f
(cd /tmp/a && restic backup -q --tag atc-gateway --host atc-gateway --time "2020-01-06 10:00:00" .)
(cd /tmp/a && restic backup -q --tag atc-gateway --host atc-gateway --time "2020-01-07 10:00:00" .)
(cd /tmp/other && restic backup -q --tag other --host other --time "2020-01-06 09:00:00" .)
`);

  const result = await runBackup(ctx.name, ctx.image, 'ls');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `ID        Time                 Host         Tags         Paths   Size
---------------------------------------------------------------------
ID  2020-01-06 10:00:00  atc-gateway  atc-gateway  /tmp/a  SIZE
ID  2020-01-07 10:00:00  atc-gateway  atc-gateway  /tmp/a  SIZE
---------------------------------------------------------------------
2 snapshots\n`,
    stderr: '',
  });
});

test('it restores the snapshot that SNAPSHOT names instead of the latest', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`restic init -q
mkdir /tmp/snap
sqlite3 /tmp/snap/gateway.db "CREATE TABLE f (v); INSERT INTO f VALUES ('older');"
(cd /tmp/snap && restic backup -q --tag atc-gateway --host atc-gateway --time "2020-01-06 10:00:00" .)
sqlite3 /tmp/snap/gateway.db "UPDATE f SET v = 'newer';"
(cd /tmp/snap && restic backup -q --tag atc-gateway --host atc-gateway --time "2020-01-07 10:00:00" .)
`);

  const listing = await ctx.runShell('restic snapshots --json\n');

  const older = z
    .array(z.object({ time: z.string(), short_id: z.string() }))
    .parse(JSON.parse(listing))
    .find((snapshot) => snapshot.time === '2020-01-06T10:00:00Z')?.short_id;

  expect(older, 'no snapshot from 2020-01-06').toBeString();

  const result = await runBackup(ctx.name, ctx.image, '-e', `SNAPSHOT=${older}`, 'restore');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `restoring snapshot ID of [/tmp/snap] at 2020-01-06 10:00:00 +0000 UTC by @atc-gateway to /tmp/tmp.X
Summary: Restored 1 files/dirs (SIZE) in T\n`,
    stderr: '',
  });

  const value = await ctx.runShell('sqlite3 /state/gateway.db "SELECT v FROM f"\n');

  expect(value).toBe('older\n');
});

test('it removes stale wal and shm files when it restores a database', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`restic init -q
mkdir /tmp/snap
sqlite3 /tmp/snap/gateway.db "CREATE TABLE f (v); INSERT INTO f VALUES ('restored');"
(cd /tmp/snap && restic backup -q --tag atc-gateway --host atc-gateway --time "2020-01-06 10:00:00" .)
echo stale > /state/gateway.db
echo stale-wal > /state/gateway.db-wal
echo stale-shm > /state/gateway.db-shm
echo kept > /state/other.db-wal
`);

  const result = await runBackup(ctx.name, ctx.image, 'restore');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `restoring snapshot ID of [/tmp/snap] at 2020-01-06 10:00:00 +0000 UTC by @atc-gateway to /tmp/tmp.X
Summary: Restored 1 files/dirs (SIZE) in T\n`,
    stderr: '',
  });

  const files = await ctx.runShell('ls -A /state\n');
  const rows = await ctx.runShell('sqlite3 /state/gateway.db "SELECT v FROM f"\n');

  expect(files).toBe('gateway.db\nother.db-wal\n');
  expect(rows).toBe('restored\n');
});
