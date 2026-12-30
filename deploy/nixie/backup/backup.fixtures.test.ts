// nixie's backup job as its CronJob runs it, in the pinned images, against a running nixie and a
// local restic repository, then a restore that a second nixie starts on; not R2 or k3s.
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { run } from '@zgeoff/testing/process';
import invariant from 'tiny-invariant';
import { z } from 'zod';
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
      '-e',
      'NIXIE_PORT=8080',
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

  // One request to nixie's API, sent from inside its container because the container has no network.
  const requestNixie = async (server: 'server' | 'restored', path: string, init: RequestInit) => {
    const answer = await runChecked([
      'docker',
      'exec',
      '-e',
      `REQUEST=${JSON.stringify({ path, init })}`,
      `${name}-${server}`,
      'bun',
      '-e',
      `const { path, init } = JSON.parse(process.env.REQUEST);
const response = await fetch('http://127.0.0.1:8080/rpc/' + path, {
  ...init,
  headers: { 'x-nixie-client': 'backup-test', ...init.headers },
});
const text = await response.text();
process.stdout.write(text);
process.exitCode = response.ok ? 0 : 1;`,
    ]);

    return answer.stdout;
  };

  const signIn = async (server: 'server' | 'restored') => {
    const printed = await runChecked([
      'docker',
      'exec',
      `${name}-${server}`,
      'nixie',
      'enrol-code',
    ]);

    const code = /^enrolment code (?<code>[^\s,]+)/mu.exec(printed.stdout)?.groups?.['code'];

    invariant(code !== undefined, 'nixie printed an enrolment code');

    const enrolled = await requestNixie(server, 'session/enrol', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        json: {
          // the restored nixie remembers the ID that signed in to the first
          clientActionID: `enrol-${server}`,
          code,
          deviceName: 'Backup test',
          tokenDelivery: 'bearer',
        },
      }),
    });

    const session = z.object({ json: z.object({ token: z.string() }) }).parse(JSON.parse(enrolled));

    return { authorization: `Bearer ${session.json.token}` };
  };

  await runChecked([
    ...command,
    '--user',
    '0',
    '--network',
    'none',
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

    // Uploads the photo and posts it in a message. nixie backs up a file only once a message holds it.
    writePhoto: async (text: string) => {
      const session = await signIn('server');

      const uploaded = await requestNixie('server', 'files/?name=photo.txt', {
        method: 'POST',
        headers: { ...session, 'content-type': 'text/plain' },
        body: text,
      });

      const fileID = z.object({ file: z.string() }).parse(JSON.parse(uploaded)).file;

      const posted = await requestNixie('server', 'operations/act', {
        method: 'POST',
        headers: { ...session, 'content-type': 'application/json' },
        body: JSON.stringify({
          json: { operation: 'conversation.post', input: { text: 'A photo.', files: [fileID] } },
        }),
      });

      // nixie answers 200 for a refused action too
      z.object({ json: z.object({ kind: z.literal('done') }) }).parse(JSON.parse(posted));

      return fileID;
    },
    readRestoredPhoto: async (fileID: string) => {
      const session = await signIn('restored');

      return requestNixie('restored', `files/${fileID}`, { headers: session });
    },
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

test('it uploads a backup with the files, which a second nixie starts on once restored', async () => {
  const ctx = await setupTest();

  await ctx.startNixie(`${ctx.name}-server`, ['-v', `${ctx.name}-data:/data`]);

  const photo = await ctx.writePhoto('a photo');

  // what a pod killed two days ago left
  await ctx.runInVolume(`mkdir -p /data/outgoing/killed
touch -d '2 days ago' /data/outgoing/killed`);

  const copy = await ctx.runCopy('first');
  const upload = await ctx.runUpload('first');
  const left = await ctx.runInVolume('ls -A /data/outgoing');

  expect([copy.exitCode, upload.exitCode, left.stdout]).toStrictEqual([0, 0, '']);

  await ctx.runRestic('restore', 'latest', '--host', 'nixie', '--target', '/restore/nixie');
  await ctx.runRestore();
  await ctx.startNixie(`${ctx.name}-restored`, ctx.restored);

  const restoredPhoto = await ctx.readRestoredPhoto(photo);

  expect(restoredPhoto).toBe('a photo');
});

test('it makes no backup while nixie is stopped', async () => {
  const ctx = await setupTest();
  const copy = await ctx.runCopy('first');

  expect(copy).toMatchObject({ exitCode: 1, stdout: expect.toStartWith('refused no-root-key') });
});

test('it uploads two overlapping backups whole, each from a folder of its own', async () => {
  const ctx = await setupTest();

  await ctx.startNixie(`${ctx.name}-server`, ['-v', `${ctx.name}-data:/data`]);

  const photo = await ctx.writePhoto('a photo');

  await ctx.runCopy('first');
  await ctx.runUpload('first');

  // both copies exist at once, then both uploads prune the one repository at once
  const copies = await Promise.all([ctx.runCopy('first'), ctx.runCopy('second')]);
  const uploads = await Promise.all([ctx.runUpload('first'), ctx.runUpload('second')]);
  const left = await ctx.runInVolume('ls -A /data/outgoing');
  const listed = await ctx.runRestic('snapshots', '--json');
  const restored = await ctx.runRestic('restore', 'latest', '--target', '/restore/nixie');

  await ctx.runRestore();
  await ctx.startNixie(`${ctx.name}-restored`, ctx.restored);

  expect([...copies, ...uploads].map((result) => result.exitCode)).toStrictEqual([0, 0, 0, 0]);
  expect([left.stdout, restored.exitCode]).toStrictEqual(['', 0]);
  expect(JSON.parse(listed.stdout)).toHaveLength(3);

  const restoredPhoto = await ctx.readRestoredPhoto(photo);

  expect(restoredPhoto).toBe('a photo');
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
