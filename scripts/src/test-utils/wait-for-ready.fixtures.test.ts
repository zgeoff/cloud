// waitForReady, against the fixture gateway image. It needs Docker and the real images, which
// scripts/src/test-utils/shell/with-fixture-images.sh builds once per run.
import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toSettledResult } from '@zgeoff/std';
import { createTempDir } from '@zgeoff/testing/fs';
import { createRunID } from './create-run-id.ts';
import { readRequiredEnv } from './read-required-env.ts';
import { registerDockerCleanup } from './register-docker-cleanup.ts';
import { runChecked } from './run-checked.ts';
import { startGateway } from './start-gateway.ts';
import { waitForReady } from './wait-for-ready.ts';

async function setupTest() {
  const script = 'scripts/src/test-utils/shell/with-fixture-images.sh';
  const gatewayImage = readRequiredEnv('FIXTURE_GATEWAY_IMAGE', script);
  const backupImage = readRequiredEnv('FIXTURE_BACKUP_IMAGE', script);
  const name = `atc-gw-ready-${readRequiredEnv('FIXTURE_RUN', script)}-${createRunID()}`;
  const tree = createTempDir('atc-gw-ready-').path;

  registerDockerCleanup({ containers: [name, `${name}-setup`], volumes: [`${name}-state`] });

  // the gateway exits at boot without its registry, and serves without reaching its daemon, a
  // dead address
  await mkdir(join(tree, 'registry'));

  await writeFile(
    join(tree, 'registry/registry.json'),
    '{"daemons":{"geoffcloud":{"address":"127.0.0.1:1","daemonID":"00000000-0000-4000-8000-000000000000"}},"defaultDaemon":"geoffcloud"}',
  );

  await runChecked(['chmod', '-R', 'a+rX', tree]);
  await runChecked(['docker', 'volume', 'create', `${name}-state`]);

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
    backupImage,
    '-c',
    'chown 65532:65532 /s',
  ]);

  // a clock that stands still until waitForReady pauses between polls, and then passes its
  // deadline at once; the pause it takes is recorded. The sleep that watches a pending poll for
  // the deadline never ends, so only a pause moves the clock.
  const pauses: number[] = [];
  const clock = { nowMs: 0, pauses };

  const wait = {
    now: () => clock.nowMs,
    sleep: (delayMs: number) => {
      if (delayMs !== 50) {
        return new Promise<void>(() => {
          // never ends
        });
      }

      clock.pauses.push(delayMs);

      clock.nowMs += 60_000;

      return Promise.resolve();
    },
  };

  return { name, tree, gatewayImage, backupImage, clock, wait };
}

// One answered poll from startGateway before the restart, and one from waitForReady after it.
// Every poll that waitForReady makes follows the restart.
test('it waits for readyz after a restart', async () => {
  const ctx = await setupTest();

  await startGateway(ctx.name, ctx.tree, ctx.gatewayImage);
  await runChecked(['docker', 'restart', ctx.name]);
  await waitForReady(ctx.name, { timeoutMs: 30_000 });

  const logs = await runChecked(['docker', 'logs', ctx.name]);

  expect({
    stdout: logs.stdout,
    stderr: logs.stderr.replaceAll(/ [0-9.]+ms$/gmu, ' Tms'),
  }).toStrictEqual({
    stdout:
      'atc-gateway: serving https://atc.fixture.invalid/mcp, listening on http://0.0.0.0:8414\n'.repeat(
        2,
      ),
    stderr: 'GET /readyz 200 Tms\n'.repeat(2),
  });
});

// nothing listens on 8414, and the stand-in clock passes the deadline at the first pause; Docker
// keeps no order between stdout and stderr, so the log lines compare sorted
test('it fails wait for ready with the containers logs when readyz never answers', async () => {
  const ctx = await setupTest();

  await runChecked([
    'docker',
    'run',
    '-d',
    '--name',
    ctx.name,
    '-p',
    '127.0.0.1::8414',
    '--entrypoint',
    '/bin/sh',
    ctx.backupImage,
    '-c',
    'echo a log line on stdout; echo a log line on stderr >&2; exec sleep 300',
  ]);

  const settled = await toSettledResult(waitForReady(ctx.name, { ...ctx.wait, timeoutMs: 1000 }));

  // the two streams' lines come in either order
  const failure = 'reason' in settled ? String(settled.reason) : 'no failure';
  const [first, ...rest] = failure.trimEnd().split('\n');

  expect([first, ...rest.toSorted()]).toStrictEqual([
    `Error: timed out after 1s waiting for ${ctx.name} to answer /readyz with 200`,
    'a log line on stderr',
    'a log line on stdout',
  ]);

  expect(ctx.clock.pauses).toStrictEqual([50]);
});

// The container has exited before the helper starts, so the helper reports it at its first poll,
// with no pause, instead of polling a port that is gone until the 30-second deadline.
test('it fails wait for ready with the containers logs as soon as the container stops', async () => {
  const ctx = await setupTest();

  await runChecked([
    'docker',
    'run',
    '-d',
    '--name',
    ctx.name,
    '-p',
    '127.0.0.1::8414',
    '--entrypoint',
    '/bin/sh',
    ctx.backupImage,
    '-c',
    'echo a log line on stdout; echo a log line on stderr >&2; exit 3',
  ]);

  await runChecked(['docker', 'wait', ctx.name]);

  const settled = await toSettledResult(waitForReady(ctx.name, { ...ctx.wait, timeoutMs: 30_000 }));

  // the two streams' lines come in either order
  const failure = 'reason' in settled ? String(settled.reason) : 'no failure';
  const [first, ...rest] = failure.trimEnd().split('\n');

  expect([first, ...rest.toSorted()]).toStrictEqual([
    `Error: ${ctx.name} stopped before it answered /readyz with 200`,
    'a log line on stderr',
    'a log line on stdout',
  ]);

  expect(ctx.clock.pauses).toStrictEqual([]);
});
