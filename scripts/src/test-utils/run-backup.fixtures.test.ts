// runBackup, against the fixture backup image. It needs Docker and the real images, which
// scripts/src/test-utils/shell/with-fixture-images.sh builds once per run.
import { expect, test } from 'bun:test';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createRunID } from './create-run-id.ts';
import { normalizeResticOutput } from './normalize-restic-output.ts';
import { readRequiredEnv } from './read-required-env.ts';
import { registerDockerCleanup } from './register-docker-cleanup.ts';
import { runBackupShell } from './run-backup-shell.ts';
import { runBackup } from './run-backup.ts';
import { runChecked } from './run-checked.ts';

async function setupTest() {
  const script = 'scripts/src/test-utils/shell/with-fixture-images.sh';
  const image = readRequiredEnv('FIXTURE_BACKUP_IMAGE', script);
  const name = `atc-gw-backup-${readRequiredEnv('FIXTURE_RUN', script)}-${createRunID()}`;
  const tree = createTempDir('atc-gw-backup-').path;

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

// The probe writes each observation, with its command's exit status, to its own file in a folder of
// the case mounted at /obs, so each one is checked on its own after one run.
test('it runs the backup image as the backup pods do', async () => {
  const ctx = await setupTest();

  const probe = join(ctx.tree, 'probe.sh');
  const observed = join(ctx.tree, 'obs');

  await mkdir(observed);
  await chmod(observed, 0o777);

  await writeFile(
    probe,
    `write_observation() {
  name="$1" status=0
  shift
  "$@" > "/obs/$name" 2>&1 || status=$?
  echo "exit $status" >> "/obs/$name"
}
write_observation uid id -u
write_observation gid id -g
write_observation env sh -c 'echo "HOME=$HOME STATE_DIR=$STATE_DIR RESTIC_REPOSITORY=$RESTIC_REPOSITORY RESTIC_PASSWORD=$RESTIC_PASSWORD SNAPSHOT=$SNAPSHOT"'
write_observation privileges grep -E '^(NoNewPrivs|CapEff):' /proc/self/status
write_observation tmp-mount awk '$2 == "/tmp" { print $2, $3 }' /proc/mounts
write_observation tmp-write touch /tmp/w
write_observation state-write touch /state/w
write_observation repo-write touch /repo/w
write_observation args printf '<%s>\\n' "$@"
`,
  );

  await chmod(probe, 0o644);

  const result = await runBackup(
    ctx.name,
    ctx.image,
    '-e',
    'SNAPSHOT=abc12345',
    '-v',
    `${probe}:/probe.sh:ro`,
    '-v',
    `${observed}:/obs`,
    '--entrypoint',
    '/bin/sh',
    '/probe.sh',
    'one',
    'two words',
  );

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const names = [
    'uid',
    'gid',
    'env',
    'privileges',
    'tmp-mount',
    'tmp-write',
    'state-write',
    'repo-write',
    'args',
  ];

  const observations = await Promise.all(
    names.map((name) => Bun.file(join(observed, name)).text()),
  );

  expect(observations).toStrictEqual([
    '65532\nexit 0\n',
    '65532\nexit 0\n',
    'HOME=/tmp STATE_DIR=/state RESTIC_REPOSITORY=/repo RESTIC_PASSWORD=fixture-only SNAPSHOT=abc12345\nexit 0\n',
    'CapEff:\t0000000000000000\nNoNewPrivs:\t1\nexit 0\n',
    '/tmp tmpfs\nexit 0\n',
    'exit 0\n',
    'exit 0\n',
    'exit 0\n',
    '<one>\n<two words>\nexit 0\n',
  ]);
});

// ls is the one mode that lists the repository's gateway snapshots, so a dropped or changed mode
// argument gives other output; each ID is random, so the case masks it
test('it runs the backup entrypoint with the arguments', async () => {
  const ctx = await setupTest();

  await runBackupShell({
    ...ctx,
    runCommand: runChecked,
    script: `restic init -q
mkdir /tmp/a && echo a > /tmp/a/gateway.db
(cd /tmp/a && restic backup -q --tag atc-gateway --host atc-gateway --time "2020-01-06 10:00:00" .)
`,
  });

  const result = await runBackup(ctx.name, ctx.image, 'ls');

  expect({ ...result, stdout: normalizeResticOutput(result.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `ID        Time                 Host         Tags         Paths   Size
---------------------------------------------------------------------
ID  2020-01-06 10:00:00  atc-gateway  atc-gateway  /tmp/a  SIZE
---------------------------------------------------------------------
1 snapshots\n`,
    stderr: '',
  });
});

// restic exits 10 when the repository does not exist, a status no other path gives
test('it returns the backup entrypoints exit status', async () => {
  const ctx = await setupTest();
  const result = await runBackup(ctx.name, ctx.image, 'ls');

  expect(result).toStrictEqual({
    exitCode: 10,
    stdout: '',
    stderr:
      'Fatal: repository does not exist: unable to open config file: stat /repo/config: no such file or directory\nIs there a repository at the following location?\n/repo\n',
  });
});

test('it refuses a docker run option without a value', async () => {
  const ctx = await setupTest();
  const result = await runBackup(ctx.name, ctx.image, '--version');

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'runBackup: the docker run option --version has no value\n',
  });
});

// A cleanup removes the containers by name, so a run that is interrupted leaves none behind.
test('it names the backup container after the case while it runs', async () => {
  const ctx = await setupTest();

  // the cleanup removes the container, which ends this run
  const running = runBackup(ctx.name, ctx.image, '--entrypoint', '/bin/sleep', '300');

  await waitFor(() => runChecked(['docker', 'exec', `${ctx.name}-backup`, 'true']), {
    label: `the container ${ctx.name}-backup to run`,
    timeoutMs: 30_000,
  });

  const container = await runChecked([
    'docker',
    'inspect',
    '-f',
    '{{.Name}} {{.State.Running}} {{.HostConfig.AutoRemove}}',
    `${ctx.name}-backup`,
  ]);

  expect(container.stdout).toBe(`/${ctx.name}-backup true true\n`);

  await runChecked(['docker', 'rm', '-f', `${ctx.name}-backup`]);
  await running;
});

test('it shares the state volume between run backup shell and run backup', async () => {
  const ctx = await setupTest();

  await runBackupShell({
    ...ctx,
    script: 'echo in state > /state/marker\n',
    runCommand: runChecked,
  });

  const result = await runBackup(ctx.name, ctx.image, '--entrypoint', '/bin/cat', '/state/marker');

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'in state\n', stderr: '' });
});

test('it shares the repository volume between run backup shell and run backup', async () => {
  const ctx = await setupTest();

  await runBackupShell({
    ...ctx,
    script: 'echo in repo > /repo/marker\n',
    runCommand: runChecked,
  });

  const result = await runBackup(ctx.name, ctx.image, '--entrypoint', '/bin/cat', '/repo/marker');

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'in repo\n', stderr: '' });
});
