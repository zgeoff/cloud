// nixie's backup job and restore script as the pods run them, with local data and key repos. A
// set's copies are opaque bytes: only nixie's commands open them, and their tests live in nixie.
// Not covered: R2, k3s, and nixie's staging and commands (docs/runbooks/nixie.md).
import { expect, test } from 'bun:test';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { z } from 'zod';
import { createRunID } from '../../../scripts/src/test-utils/create-run-id.ts';
import { createStubRacingRestic } from '../../../scripts/src/test-utils/create-stub-racing-restic.ts';
import { normalizeResticOutput } from '../../../scripts/src/test-utils/normalize-restic-output.ts';
import { registerDockerCleanup } from '../../../scripts/src/test-utils/register-docker-cleanup.ts';
import { runChecked } from '../../../scripts/src/test-utils/run-checked.ts';

// The data volume, the two repos and the restore's copy directory, each owned by nixie's uid, as
// fsGroup 10001 leaves the pod's volumes. The retained restore Job pins the v1 image.
async function setupTest() {
  const name = `nixie-backup-${createRunID()}`;
  const tree = createTempDir('nixie-backup-').path;

  registerDockerCleanup({
    containers: [
      `${name}-staging`,
      `${name}-job`,
      `${name}-restore`,
      `${name}-shell`,
      `${name}-setup`,
    ],
    volumes: [`${name}-state`, `${name}-data`, `${name}-keys`, `${name}-copy`],
  });

  const manifest = await readFile(join(import.meta.dir, '../restore-job.yaml'), 'utf8');

  const container = z.object({ name: z.string(), image: z.string() });
  const pod = z.object({ initContainers: z.array(container) });
  const job = z.object({ spec: z.object({ template: z.object({ spec: pod }) }) });
  const restoreJob = job.parse(Bun.YAML.parse(manifest));

  const fetch = restoreJob.spec.template.spec.initContainers.find(
    (entry) => entry.name === 'fetch',
  );

  const image = z
    .string()
    .regex(/^ghcr\.io\/zgeoff\/nixie-backup:0\.183\.1@sha256:[0-9a-f]{64}$/u)
    .parse(fetch?.image);

  for (const volume of ['state', 'data', 'keys', 'copy']) {
    await runChecked(['docker', 'volume', 'create', `${name}-${volume}`]);
  }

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
    `${name}-data:/d`,
    '-v',
    `${name}-keys:/k`,
    '-v',
    `${name}-copy:/c`,
    image,
    '-c',
    'chown 10001:10001 /s /d /k /c',
  ]);

  const script = join(import.meta.dir, 'restore.sh');

  const security = [
    '--user',
    '10001:10001',
    '--security-opt',
    'no-new-privileges',
    '--cap-drop',
    'ALL',
  ];

  const repoEnv = [
    '-e',
    'NIXIE_BACKUP_DATA_REPOSITORY=/repos/data',
    '-e',
    'NIXIE_BACKUP_DATA_PASSWORD=data-fixture-only',
    '-e',
    'NIXIE_BACKUP_KEY_REPOSITORY=/repos/keys',
    '-e',
    'NIXIE_BACKUP_KEY_PASSWORD=key-fixture-only',
  ];

  const repoMounts = ['-v', `${name}-data:/repos/data`, '-v', `${name}-keys:/repos/keys`];

  // a shell as nixie's uid with every volume mounted, which runs the script with errexit, for
  // arranging and reading state; returns its stdout, and fails the test when it fails
  const runShell = async (shellScript: string, ...options: readonly string[]) => {
    const result = await runChecked(
      [
        'docker',
        'run',
        '--rm',
        '-i',
        '--name',
        `${name}-shell`,
        ...security,
        '--tmpfs',
        '/tmp',
        '-e',
        'HOME=/tmp',
        '-v',
        `${name}-state:/state`,
        ...repoMounts,
        '-v',
        `${name}-copy:/tmp/nixie-backup`,
        ...options,
        '--entrypoint',
        '/bin/sh',
        image,
        '-es',
      ],
      { input: shellScript },
    );

    return result.stdout;
  };

  // one run of the CronJob's pod, the staging init container then the job, with the pod's user,
  // security settings and mounts, and the two local repos in place of R2. A set-up run passes
  // runChecked, so a failed job fails the test.
  const runJob = async (runCommand = run) => {
    await runChecked([
      'docker',
      'run',
      '--rm',
      '--name',
      `${name}-staging`,
      ...security,
      '--read-only',
      '-v',
      `${name}-state:/state`,
      '--entrypoint',
      'mkdir',
      image,
      '-p',
      '-m',
      '0700',
      '/state/backup',
    ]);

    return runCommand([
      'docker',
      'run',
      '--rm',
      '--name',
      `${name}-job`,
      ...security,
      '--read-only',
      '--tmpfs',
      '/tmp',
      '-e',
      'HOME=/tmp',
      '-e',
      'NIXIE_BACKUP_STAGING_DIR=/backup',
      '--mount',
      `type=volume,src=${name}-state,dst=/backup,volume-subpath=backup`,
      ...repoMounts,
      ...repoEnv,
      image,
      'run',
    ]);
  };

  return {
    name,
    tree,
    image,
    runShell,
    runJob,

    // writes each set, as <sequence>:<kind>, into the staging folder as nixie stages one: both
    // copies, the manifest with each copy's size and checksum, then the marker last
    writeSets: (...sets: readonly string[]) =>
      runShell(
        `mkdir -p -m 0700 /state/backup
for set in $SETS; do
  sequence="\${set%%:*}"
  dir="/state/backup/$(printf '%012d' "$sequence")"
  mkdir -m 0700 "$dir"
  copies=""
  for file in nixie.db keys.db; do
    printf '%s of set %s\\n' "$file" "$sequence" > "$dir/$file"
    sum="$(sha256sum "$dir/$file" | cut -d' ' -f1)"
    copies="$copies\${copies:+,}{\\"name\\":\\"$file\\",\\"bytes\\":$(stat -c %s "$dir/$file"),\\"sha256\\":\\"$sum\\"}"
  done
  printf '{"format":1,"kind":"%s","sequence":%s,"stagedAt":1798761600000,"copies":[%s]}\\n' \\
    "\${set#*:}" "$sequence" "$copies" > "$dir/manifest.json"
  : > "$dir/complete"
done
`,
        '-e',
        `SETS=${sets.join(' ')}`,
      ),

    // each repo's snapshots
    readRepo: async (repo: 'data' | 'keys') => {
      const password = repo === 'data' ? 'data-fixture-only' : 'key-fixture-only';

      const listing = await runShell(
        `RESTIC_REPOSITORY=/repos/${repo} RESTIC_PASSWORD=${password} restic snapshots --json\n`,
      );

      const texts = z.array(z.string());
      const snapshot = z.object({ id: z.string(), paths: texts, tags: texts });
      const parsed: unknown = JSON.parse(listing);

      return z.array(snapshot).parse(parsed);
    },

    // a set's receipt, or the empty string when the set holds none
    readReceiptText: (sequence: number) =>
      runShell(
        `cat /state/backup/${String(sequence).padStart(12, '0')}/receipt.json 2> /dev/null || true\n`,
      ),

    parseReceipt: (text: string) =>
      z
        .object({
          status: z.string(),
          sequence: z.number().optional(),
          prune: z.string().nullable().optional(),
          check: z.string().nullable().optional(),
          failure: z.string().nullable().optional(),
          dataSnapshotID: z.string().nullable().optional(),
          keySnapshotID: z.string().nullable().optional(),
          removedKeySnapshotIDs: z.array(z.string()).optional(),
        })
        .parse(JSON.parse(text)),

    // the job's log without its times
    toEvents: (log: string) => log.replaceAll(/"time":"[^"]+",/gu, ''),

    // the restore Job's fetch container, with SNAPSHOT empty as the Job sets it; options go to
    // `docker run` after the Job's own
    runRestore: (mode: string, ...options: readonly string[]) =>
      run([
        'docker',
        'run',
        '--rm',
        '--name',
        `${name}-restore`,
        ...security,
        '--tmpfs',
        '/tmp',
        '-e',
        'HOME=/tmp',
        '-e',
        'SNAPSHOT=',
        '-v',
        `${name}-copy:/tmp/nixie-backup`,
        ...repoMounts,
        ...repoEnv,
        '-v',
        `${script}:/opt/nixie-backup/restore.sh:ro`,
        '-v',
        `${join(import.meta.dir, 'pick-newest-set.ts')}:/opt/nixie-backup/pick-newest-set.ts:ro`,
        ...options,
        '--entrypoint',
        '/bin/sh',
        image,
        '/opt/nixie-backup/restore.sh',
        mode,
      ]),
  };
}

test('it publishes a staged set to both repos and leaves only its receipt and marker', async () => {
  const ctx = await setupTest();

  await ctx.writeSets('1:scheduled');

  const result = await ctx.runJob();

  expect({ ...result, stdout: ctx.toEvents(result.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `{"event":"backup.set_published","sequence":1}\n`,
    stderr: '',
  });

  const state = await ctx.runShell('ls -A /state/backup/000000000001\n');

  expect(state).toBe('complete\nmanifest.json\nreceipt.json\n');

  const receiptText = await ctx.readReceiptText(1);

  const receipt = ctx.parseReceipt(receiptText);

  const data = await ctx.readRepo('data');
  const keys = await ctx.readRepo('keys');

  expect({
    status: receipt.status,
    sequence: receipt.sequence,
    prune: receipt.prune,
    check: receipt.check,
    failure: receipt.failure,
    removed: receipt.removedKeySnapshotIDs?.length,
  }).toStrictEqual({
    status: 'published',
    sequence: 1,
    prune: 'passed',
    check: 'passed',
    failure: null,
    removed: 0,
  });

  expect(data.map((snapshot) => [snapshot.paths, snapshot.tags])).toStrictEqual([
    [['/nixie.db'], ['set-1', 'kind-scheduled', 'publish-1']],
  ]);

  expect(keys.map((snapshot) => [snapshot.paths, snapshot.tags])).toStrictEqual([
    [['/keys.db'], ['set-1', 'kind-scheduled', 'publish-1']],
  ]);

  expect([receipt.dataSnapshotID, receipt.keySnapshotID]).toStrictEqual([data[0]?.id, keys[0]?.id]);
});

// a forget stages a set at once, and its key snapshot must be the only one left
test('it keeps the newest sets key snapshot alone and every data snapshot', async () => {
  const ctx = await setupTest();

  await ctx.writeSets('1:scheduled');
  await ctx.runJob(runChecked);
  await ctx.writeSets('2:forget');

  const result = await ctx.runJob();

  expect({ ...result, stdout: ctx.toEvents(result.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `{"event":"backup.set_published","sequence":2}\n`,
    stderr: '',
  });

  const keys = await ctx.readRepo('keys');
  const data = await ctx.readRepo('data');
  const receiptText = await ctx.readReceiptText(2);

  const receipt = ctx.parseReceipt(receiptText);

  expect(keys.map((snapshot) => [snapshot.paths, snapshot.tags])).toStrictEqual([
    [['/keys.db'], ['set-2', 'kind-forget', 'publish-2']],
  ]);

  expect(data.flatMap((snapshot) => snapshot.tags.slice(0, 1)).toSorted()).toStrictEqual([
    'set-1',
    'set-2',
  ]);

  expect([receipt.status, receipt.removedKeySnapshotIDs?.length]).toStrictEqual(['published', 1]);
});

// Why the CronJob never retries a pod: a key repo that refuses writes fails the set's receipt and
// the run, and a second run skips that set and exits 0, so a retried Job would end as a success.
test('it fails a run whose set fails and passes its rerun with the receipt unchanged', async () => {
  const ctx = await setupTest();

  await ctx.writeSets('1:scheduled');
  await ctx.runShell('chmod 0500 /repos/keys\n');

  const first = await ctx.runJob();
  const before = await ctx.runShell('cat /state/backup/000000000001/receipt.json\n');
  const rerun = await ctx.runJob();

  // restic creates the repo's folders in parallel, so the first refused one varies
  expect({
    ...first,
    stdout: ctx
      .toEvents(first.stdout)
      .replace(/mkdir \/repos\/keys\/[a-z]+:/u, 'mkdir /repos/keys/FOLDER:'),
  }).toStrictEqual({
    exitCode: 1,
    stdout: `{"event":"backup.set_failed","level":"error","sequence":1,"failure":"restic init in the key repo exited 1: Fatal: Fatal: create repository at /repos/keys failed: mkdir /repos/keys/FOLDER: permission denied"}\n`,
    stderr: '',
  });

  expect(rerun).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const after = await ctx.runShell('cat /state/backup/000000000001/receipt.json\n');

  expect(after).toBe(before);
  expect(ctx.parseReceipt(after).status).toBe('failed');
});

// The data repo's newest snapshot is set 3's, whose key snapshot never landed, as a failed key step
// leaves it; the restore still pairs the key repo's set 2 with set 2's nixie.db. It restores keys.db
// first, while a backup run that removes the picked key snapshot is least likely.
test('it restores keys db and the nixie db of the same set from the two repos', async () => {
  const ctx = await setupTest();

  await ctx.writeSets('1:scheduled');
  await ctx.runJob(runChecked);
  await ctx.writeSets('2:forget');
  await ctx.runJob(runChecked);

  await ctx.runShell(`echo 'nixie.db of set 3' | RESTIC_REPOSITORY=/repos/data RESTIC_PASSWORD=data-fixture-only \\
  restic backup -q --host nixie --tag set-3 --tag kind-scheduled --stdin --stdin-filename nixie.db
`);

  const result = await ctx.runRestore('restore');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `restoring snapshot ID of [/keys.db] at NOW +0000 UTC by nixie@nixie to /tmp/nixie-backup
Summary: Restored 1 files/dirs (SIZE) in T
restoring snapshot ID of [/nixie.db] at NOW +0000 UTC by nixie@nixie to /tmp/nixie-backup
Summary: Restored 1 files/dirs (SIZE) in T\n`,
    stderr: '',
  });

  const copy = await ctx.runShell(`cd /tmp/nixie-backup && stat -c '%n %u:%g' * | sort
cat nixie.db keys.db
`);

  expect(copy).toBe(
    `keys.db 10001:10001
nixie.db 10001:10001
nixie.db of set 2
keys.db of set 2\n`,
  );
});

// Set 2's key snapshot stays beside set 10's, as a failed removal leaves it. restic lists snapshots
// oldest first, and set-10 sorts before set-2 as text, so only the set's number picks set 10.
test('it restores the set with the highest number when the key repo holds two', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`RESTIC_REPOSITORY=/repos/data RESTIC_PASSWORD=data-fixture-only restic init -q
RESTIC_REPOSITORY=/repos/keys RESTIC_PASSWORD=key-fixture-only restic init -q
for sequence in 2 10; do
  echo "nixie.db of set $sequence" | RESTIC_REPOSITORY=/repos/data RESTIC_PASSWORD=data-fixture-only \\
    restic backup -q --host nixie --tag "set-$sequence" --tag kind-scheduled --stdin \\
    --stdin-filename nixie.db
  echo "keys.db of set $sequence" | RESTIC_REPOSITORY=/repos/keys RESTIC_PASSWORD=key-fixture-only \\
    restic backup -q --host nixie --tag "set-$sequence" --tag kind-scheduled --stdin \\
    --stdin-filename keys.db
done
`);

  const result = await ctx.runRestore('restore');

  expect(result).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

  const copy = await ctx.runShell('cat /tmp/nixie-backup/nixie.db /tmp/nixie-backup/keys.db\n');

  expect(copy).toBe(
    `nixie.db of set 10
keys.db of set 10\n`,
  );
});

// A snapshot's host, like its paths, is free text that can read set-<n>; only its tags name a set.
test('it reads a backup set only from a snapshots tags', async () => {
  const ctx = await setupTest();

  await ctx.writeSets('1:scheduled');
  await ctx.runJob(runChecked);

  await ctx.runShell(`echo 'a note' | RESTIC_REPOSITORY=/repos/keys RESTIC_PASSWORD=key-fixture-only \\
  restic backup -q --host set-99 --stdin --stdin-filename set-99
`);

  const result = await ctx.runRestore('restore');

  expect(result).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

  const copy = await ctx.runShell('cat /tmp/nixie-backup/nixie.db /tmp/nixie-backup/keys.db\n');

  expect(copy).toBe(`nixie.db of set 1
keys.db of set 1\n`);
});

// A backup run publishes set 3 and removes set 2's key snapshot between the restore's pick of set 2
// and its key restore, as a run that the restore races does; the restore then picks set 3.
test('it restores the newer set when a backup run removes the picked key snapshot', async () => {
  const ctx = await setupTest();

  const bin = join(ctx.tree, 'bin');
  const race = join(ctx.tree, 'race.sh');

  await ctx.writeSets('1:scheduled');
  await ctx.runJob(runChecked);
  await ctx.writeSets('2:scheduled');
  await ctx.runJob(runChecked);

  await mkdir(bin);

  await createStubRacingRestic({
    bin,
    realRestic: '/usr/local/bin/restic',
    raceScript: '/opt/race/race.sh',
    state: '/tmp',
  });

  await writeFile(
    race,
    `set -e
data() { RESTIC_REPOSITORY=/repos/data RESTIC_PASSWORD=data-fixture-only /usr/local/bin/restic "$@"; }
keys() { RESTIC_REPOSITORY=/repos/keys RESTIC_PASSWORD=key-fixture-only /usr/local/bin/restic "$@"; }
echo 'nixie.db of set 3' | data backup -q --host nixie --tag set-3 --tag kind-scheduled --stdin \\
  --stdin-filename nixie.db
echo 'keys.db of set 3' | keys backup -q --host nixie --tag set-3 --tag kind-scheduled --stdin \\
  --stdin-filename keys.db
keys forget -q --keep-last 1 --prune > /dev/null
`,
  );

  // nixie's uid reads both through their read-only mounts
  await chmod(race, 0o644);
  await chmod(ctx.tree, 0o755);
  await chmod(bin, 0o755);

  const result = await ctx.runRestore(
    'restore',
    '-v',
    `${bin}/restic:/usr/local/sbin/restic:ro`,
    '-v',
    `${race}:/opt/race/race.sh:ro`,
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: expect.toBeString(),
    stderr: `Fatal: failed to find snapshot: snapshot filter (Paths:[] Tags:[[set-2, publish-2]] Hosts:[]): no snapshot found\n`,
  });

  const copy = await ctx.runShell('cat /tmp/nixie-backup/nixie.db /tmp/nixie-backup/keys.db\n');

  expect(copy).toBe(
    `nixie.db of set 3
keys.db of set 3\n`,
  );
});

// an older nixie.db beside the newest keys.db keeps every forget since
test('it restores the nixie db that SNAPSHOT names beside the newest keys db', async () => {
  const ctx = await setupTest();

  await ctx.writeSets('1:scheduled');
  await ctx.runJob(runChecked);
  await ctx.writeSets('2:scheduled');
  await ctx.runJob(runChecked);

  const olderReceipt = await ctx.readReceiptText(1);

  const older = ctx.parseReceipt(olderReceipt).dataSnapshotID;

  const result = await ctx.runRestore('restore', '-e', `SNAPSHOT=${older}`);

  expect(result).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

  const copy = await ctx.runShell('cat /tmp/nixie-backup/nixie.db /tmp/nixie-backup/keys.db\n');

  expect(copy).toBe(
    `nixie.db of set 1
keys.db of set 2\n`,
  );
});

// a restore starts nixie's set sequence again from the restored database, so a later publish can
// hold a lower set: the publish number, not the set, orders the two snapshots
test('it restores a SNAPSHOT of an earlier publish whose set is higher', async () => {
  const ctx = await setupTest();

  await ctx.writeSets('5:scheduled');
  await ctx.runJob(runChecked);

  const earlierReceipt = await ctx.readReceiptText(5);

  const earlier = ctx.parseReceipt(earlierReceipt).dataSnapshotID;

  await ctx.runShell('rm -r /state/backup/000000000005\n');
  await ctx.writeSets('2:scheduled');
  await ctx.runJob(runChecked);

  const result = await ctx.runRestore('restore', '-e', `SNAPSHOT=${earlier}`);

  expect(result).toStrictEqual({ exitCode: 0, stdout: expect.toBeString(), stderr: '' });

  const copy = await ctx.runShell('cat /tmp/nixie-backup/nixie.db /tmp/nixie-backup/keys.db\n');

  expect(copy).toBe(`nixie.db of set 5
keys.db of set 2\n`);
});

// set 2's data snapshot landed and its key snapshot did not, so set 2's records have no keys
test('it refuses a SNAPSHOT whose set is newer than the key repos', async () => {
  const ctx = await setupTest();

  await ctx.writeSets('1:scheduled');
  await ctx.runJob(runChecked);

  const listing =
    await ctx.runShell(`echo 'nixie.db of set 2' | RESTIC_REPOSITORY=/repos/data RESTIC_PASSWORD=data-fixture-only \\
  restic backup -q --json --host nixie --tag set-2 --tag kind-scheduled --stdin --stdin-filename nixie.db |
  grep -o '"snapshot_id":"[0-9a-f]*"' | cut -d'"' -f4
`);

  const newer = listing.trimEnd();

  const result = await ctx.runRestore('restore', '-e', `SNAPSHOT=${newer}`);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `the data snapshot ${newer} holds set-2, newer than the key repo's set-1,publish-1\n`,
  });

  const copy = await ctx.runShell('ls -A /tmp/nixie-backup\n');

  expect(copy).toBe('');
});

// a snapshot with no set tag, such as one tagged nixie that holds both databases, pairs with no
// key snapshot
test('it refuses a SNAPSHOT that holds no backup set', async () => {
  const ctx = await setupTest();

  await ctx.writeSets('1:scheduled');
  await ctx.runJob(runChecked);

  const listing =
    await ctx.runShell(`mkdir /tmp/old && echo old > /tmp/old/nixie.db && echo old > /tmp/old/keys.db
cd /tmp/old && RESTIC_REPOSITORY=/repos/data RESTIC_PASSWORD=data-fixture-only \\
  restic backup -q --json --host nixie --tag nixie . | grep -o '"snapshot_id":"[0-9a-f]*"' | cut -d'"' -f4
`);

  const old = listing.trimEnd();

  const result = await ctx.runRestore('restore', '-e', `SNAPSHOT=${old}`);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `the data snapshot ${old} holds no backup set\n`,
  });

  const copy = await ctx.runShell('ls -A /tmp/nixie-backup\n');

  expect(copy).toBe('');
});

// a copy directory that holds files already would mix them into the restore
test('it refuses a restore into a copy directory that is not empty', async () => {
  const ctx = await setupTest();

  await ctx.writeSets('1:scheduled');
  await ctx.runJob(runChecked);
  await ctx.runShell("echo 'already here' > /tmp/nixie-backup/nixie.db\n");

  const result = await ctx.runRestore('restore');

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: '/tmp/nixie-backup is not empty\n',
  });

  const copy = await ctx.runShell('ls -A /tmp/nixie-backup; cat /tmp/nixie-backup/nixie.db\n');

  expect(copy).toBe('nixie.db\nalready here\n');
});

// before the job's first set, the key repo holds no keys.db to pair with any nixie.db
test('it refuses a restore while the key repo holds no snapshot', async () => {
  const ctx = await setupTest();

  await ctx.runShell(`RESTIC_REPOSITORY=/repos/data RESTIC_PASSWORD=data-fixture-only restic init -q
RESTIC_REPOSITORY=/repos/keys RESTIC_PASSWORD=key-fixture-only restic init -q
`);

  const result = await ctx.runRestore('restore');

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'the key repo holds no snapshot of a backup set\n',
  });

  const copy = await ctx.runShell('ls -A /tmp/nixie-backup\n');

  expect(copy).toBe('');
});

// each ID and time is new on every run, so the case masks them
test('it lists both repos in ls mode', async () => {
  const ctx = await setupTest();

  await ctx.writeSets('1:forget');
  await ctx.runJob(runChecked);

  const result = await ctx.runRestore('ls');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `data repo:
ID        Time                 Host        Tags                         Paths      Size
---------------------------------------------------------------------------------------
ID  NOW  nixie       set-1,kind-forget,publish-1  /nixie.db  SIZE
---------------------------------------------------------------------------------------
Timestamps shown in local time
1 snapshots
key repo:
ID        Time                 Host        Tags                         Paths     Size
--------------------------------------------------------------------------------------
ID  NOW  nixie       set-1,kind-forget,publish-1  /keys.db  SIZE
--------------------------------------------------------------------------------------
Timestamps shown in local time
1 snapshots\n`,
    stderr: '',
  });
});

test('it rejects an unknown mode with its usage', async () => {
  const ctx = await setupTest();
  const result = await ctx.runRestore('backup');

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: nixie-restore restore|ls\n',
  });
});
