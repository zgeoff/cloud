// runBackupShell, against the fixture backup image. It needs Docker and the real images, which
// scripts/src/test-utils/shell/with-fixture-images.sh builds once per run.
import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createRunID } from './create-run-id.ts';
import { readRequiredEnv } from './read-required-env.ts';
import { registerDockerCleanup } from './register-docker-cleanup.ts';
import { runBackupShell } from './run-backup-shell.ts';
import { runChecked } from './run-checked.ts';

async function setupTest() {
  const script = 'scripts/src/test-utils/shell/with-fixture-images.sh';
  const image = readRequiredEnv('FIXTURE_BACKUP_IMAGE', script);
  const name = `atc-gw-shell-${readRequiredEnv('FIXTURE_RUN', script)}-${createRunID()}`;
  const tree = createTempDir('atc-gw-shell-').path;

  registerDockerCleanup({
    containers: [name, `${name}-backup`, `${name}-shell`, `${name}-setup`],
    volumes: [`${name}-state`, `${name}-repo`],
  });

  // writable by the nonroot uid, so only the read-only mount refuses a write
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

  return { tree, name, image };
}

// runBackupShell mounts no folder of the case that the probe could write, so the probe writes each
// observation, with its command's exit status, to its own file under /tmp/obs and prints them.
test('it runs the backup shell script from stdin as the backup pods do with the seed read only', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.tree, 'seed/note'), 'seeded\n', { mode: 0o644 });

  const result = await runBackupShell({
    ...ctx,
    script: `write_observation() {
  name="$1" status=0
  shift
  "$@" > "/tmp/obs/$name" 2>&1 || status=$?
  echo "exit $status" >> "/tmp/obs/$name"
}
mkdir /tmp/obs
write_observation uid id -u
write_observation gid id -g
write_observation env sh -c 'echo "HOME=$HOME RESTIC_REPOSITORY=$RESTIC_REPOSITORY RESTIC_PASSWORD=$RESTIC_PASSWORD STATE_DIR=\${STATE_DIR:-unset}"'
write_observation privileges grep -E '^(NoNewPrivs|CapEff):' /proc/self/status
write_observation tmp-mount awk '$2 == "/tmp" { print $2, $3 }' /proc/mounts
write_observation tmp-write touch /tmp/w
write_observation state-write touch /state/w
write_observation repo-write touch /repo/w
write_observation seed-read cat /seed/note
write_observation seed-write touch /seed/w
for name in uid gid env privileges tmp-mount tmp-write state-write repo-write seed-read seed-write; do
  echo "== $name"
  cat "/tmp/obs/$name"
done
`,
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `== uid
65532
exit 0
== gid
65532
exit 0
== env
HOME=/tmp RESTIC_REPOSITORY=/repo RESTIC_PASSWORD=fixture-only STATE_DIR=unset
exit 0
== privileges
CapEff:\t0000000000000000
NoNewPrivs:\t1
exit 0
== tmp-mount
/tmp tmpfs
exit 0
== tmp-write
exit 0
== state-write
exit 0
== repo-write
exit 0
== seed-read
seeded
exit 0
== seed-write
touch: /seed/w: Read-only file system
exit 1
`,
    stderr: '',
  });
});

test('it stops the backup shell at the first failing command', async () => {
  const ctx = await setupTest();
  const result = await runBackupShell({ ...ctx, script: 'echo before; false; echo after\n' });

  expect(result).toStrictEqual({ exitCode: 1, stdout: 'before\n', stderr: '' });
});

test('it replaces a default with a trailing docker run option', async () => {
  const ctx = await setupTest();

  const result = await runBackupShell({
    ...ctx,
    script: 'echo "$(id -u):$(id -g) $STATE_DIR"\n',
    options: ['--user', '10001:10001', '-e', 'STATE_DIR=/state'],
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '10001:10001 /state\n', stderr: '' });
});

test('it refuses a trailing docker run option without a value', async () => {
  const ctx = await setupTest();

  const result = await runBackupShell({
    ...ctx,
    script: 'touch /state/ran\n',
    options: ['--user'],
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'runBackupShell: the docker run option --user has no value\n',
  });

  const state = await runBackupShell({ ...ctx, script: 'ls -A /state\n' });

  expect(state).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

test('it names the backup shell container after the case while it runs', async () => {
  const ctx = await setupTest();

  // the cleanup removes the container, which ends this run
  const running = runBackupShell({ ...ctx, script: 'exec sleep 300\n' });

  await waitFor(() => runChecked(['docker', 'exec', `${ctx.name}-shell`, 'true']), {
    label: `the container ${ctx.name}-shell to run`,
    timeoutMs: 30_000,
  });

  const container = await runChecked([
    'docker',
    'inspect',
    '-f',
    '{{.Name}} {{.State.Running}} {{.HostConfig.AutoRemove}}',
    `${ctx.name}-shell`,
  ]);

  expect(container.stdout).toBe(`/${ctx.name}-shell true true\n`);

  await runChecked(['docker', 'rm', '-f', `${ctx.name}-shell`]);
  await running;
});
