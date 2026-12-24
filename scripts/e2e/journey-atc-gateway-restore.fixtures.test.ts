// An operator restores the atc gateway's state from a backup, as docs/runbooks/atc-gateway.md
// describes. Each step needs the state the one before left, so the journey checks as it goes. Run it
// through scripts/run-atc-gateway-fixture-tests.ts.
import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readVersionPin } from '../read-version-pin.ts';
import { createRunID } from '../src/test-utils/create-run-id.ts';
import { normalizeResticOutput } from '../src/test-utils/normalize-restic-output.ts';
import { readRequiredEnv } from '../src/test-utils/read-required-env.ts';
import { registerDockerCleanup } from '../src/test-utils/register-docker-cleanup.ts';
import { runBackupShell } from '../src/test-utils/run-backup-shell.ts';
import { runBackup } from '../src/test-utils/run-backup.ts';
import { runChecked } from '../src/test-utils/run-checked.ts';
import { startGateway } from '../src/test-utils/start-gateway.ts';

// The registry the gateway reads, whose daemon is a dead address (the gateway serves without
// reaching it), a seed directory the backup shell reads at /seed, and a state volume and a restic
// repository volume owned by the nonroot uid, as fsGroup 65532 leaves the pod's new volume.
async function setupTest() {
  const script = 'scripts/src/test-utils/shell/with-fixture-images.sh';
  const gatewayImage = readRequiredEnv('FIXTURE_GATEWAY_IMAGE', script);
  const backupImage = readRequiredEnv('FIXTURE_BACKUP_IMAGE', script);
  const name = `atc-gw-restore-${readRequiredEnv('FIXTURE_RUN', script)}-${createRunID()}`;
  const tree = createTempDir('atc-gw-restore-').path;

  const resticImage = await readVersionPin(
    join(import.meta.dir, '../../images/atc-gateway/versions.env'),
    'RESTIC_IMAGE',
  );

  registerDockerCleanup({
    containers: [name, `${name}-backup`, `${name}-shell`, `${name}-setup`],
    volumes: [`${name}-state`, `${name}-repo`],
  });

  await mkdir(join(tree, 'registry'));
  await mkdir(join(tree, 'seed'));

  await writeFile(
    join(tree, 'registry/registry.json'),
    '{"daemons":{"geoffcloud":{"address":"127.0.0.1:1","daemonID":"00000000-0000-4000-8000-000000000000"}},"defaultDaemon":"geoffcloud"}',
  );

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
    name,
    start: () => startGateway(name, tree, gatewayImage),
    runGateway: (...args: readonly string[]) =>
      runChecked(['docker', 'exec', name, '/usr/local/bin/atc-gateway', ...args]),
    runBackup: (mode: string) => runBackup(name, backupImage, mode),

    runShell: async (shellScript: string) => {
      const result = await runBackupShell({ name, image: backupImage, tree, script: shellScript });

      if (result.exitCode !== 0) {
        throw new Error(
          `the backup shell exited ${result.exitCode}:\n${result.stdout}${result.stderr}`,
        );
      }

      return result.stdout;
    },
  };
}

// the backup and the restore run as their pods do, so the restored files carry the restore's own
// uid and the modes the gateway gave them, with no chown after it
test('it restores a stored client after a backup a wipe and a restore', async () => {
  const ctx = await setupTest();

  await ctx.start();

  const added = await ctx.runGateway(
    'auth',
    'client',
    'add',
    'fixture-client',
    '--redirect-uri',
    'https://client.fixture.invalid/callback',
  );

  const clientID = /^Added fixture-client\. Its client ID is (?<id>[A-Za-z0-9]*)$/mu.exec(
    added.stdout,
  )?.groups?.['id'];

  expect(clientID, `no client ID in the add output: ${added.stdout}`).toBeString();

  const backup = await ctx.runBackup('backup');

  expect({ ...backup, stdout: normalizeResticOutput(backup.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `created restic repository ID at /repo

Please note that knowledge of your password is required to access
the repository. Losing your password means that your data is
irrecoverably lost.
no parent snapshot found, will read all files

Files:           2 new,     0 changed,     0 unmodified
Dirs:            0 new,     0 changed,     0 unmodified
Added to the repository: SIZE (SIZE stored)

processed 2 files, SIZE in T
snapshot ID saved
Applying Policy: keep 7 daily, 4 weekly snapshots
keep 1 snapshots:
ID        Time                 Host         Tags         Reasons          Paths                    Size
--------------------------------------------------------------------------------------------------------------
ID  NOW  atc-gateway  atc-gateway  daily snapshot   /tmp/atc-gateway-backup  SIZE
                                                         weekly snapshot
--------------------------------------------------------------------------------------------------------------
1 snapshots
\n`,
    stderr: '',
  });

  await runChecked(['docker', 'stop', ctx.name]);
  await runChecked(['docker', 'rm', ctx.name]);

  const wiped = await ctx.runShell('rm -f /state/*.db*; ls -A /state\n');

  expect(wiped).toBe('');

  const restore = await ctx.runBackup('restore');

  expect({ ...restore, stdout: normalizeResticOutput(restore.stdout) }).toStrictEqual({
    exitCode: 0,
    stdout: `restoring snapshot ID of [/tmp/atc-gateway-backup] at NOW +0000 UTC by @atc-gateway to /tmp/tmp.X
Summary: Restored 2 files/dirs (SIZE) in T\n`,
    stderr: '',
  });

  await ctx.start();

  const restored = await ctx.runShell('cd /state && stat -c "%n %u %g %a" *.db\n');

  expect(restored).toBe('gateway.db 65532 65532 644\nmcp-auth.db 65532 65532 600\n');

  const clients = await ctx.runGateway('auth', 'client', 'list');

  expect(clients).toStrictEqual({
    exitCode: 0,
    stdout: `${clientID}  fixture-client  https://client.fixture.invalid/callback\n`,
    stderr: '',
  });
});
