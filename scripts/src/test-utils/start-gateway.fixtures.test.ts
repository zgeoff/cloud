// startGateway, against the fixture gateway image. It needs Docker and the real images, which
// scripts/src/test-utils/shell/with-fixture-images.sh builds once per run.
import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { z } from 'zod';
import { createRunID } from './create-run-id.ts';
import { readRequiredEnv } from './read-required-env.ts';
import { registerDockerCleanup } from './register-docker-cleanup.ts';
import { runChecked } from './run-checked.ts';
import { startGateway } from './start-gateway.ts';

async function setupTest() {
  const script = 'scripts/src/test-utils/shell/with-fixture-images.sh';
  const gatewayImage = readRequiredEnv('FIXTURE_GATEWAY_IMAGE', script);
  const backupImage = readRequiredEnv('FIXTURE_BACKUP_IMAGE', script);
  const name = `atc-gw-start-${readRequiredEnv('FIXTURE_RUN', script)}-${createRunID()}`;
  const tree = createTempDir('atc-gw-start-').path;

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

  return { name, tree, gatewayImage, backupImage };
}

// One docker inspect of the started container, projected to the configuration the Deployment sets,
// is one result: its options, security, env and args come together.
test('it starts the gateway container with the configuration the deployment sets', async () => {
  const ctx = await setupTest();

  await startGateway(ctx.name, ctx.tree, ctx.gatewayImage);

  const inspected = await runChecked(['docker', 'inspect', ctx.name]);

  const strings = z.array(z.string());
  const mounts = z.record(z.string(), z.string());

  const hostConfig = z.object({
    ReadonlyRootfs: z.boolean(),
    SecurityOpt: strings,
    CapDrop: strings,
    Tmpfs: mounts,
    Binds: strings,
    PortBindings: z.unknown(),
  });

  const config = z.object({ Cmd: strings, Env: strings });
  const schema = z.tuple([z.object({ HostConfig: hostConfig, Config: config })]);
  const parsed: unknown = JSON.parse(inspected.stdout);
  const [container] = schema.parse(parsed);

  // docker keeps no order in the binds or the env it reports, so both are sorted
  expect({
    ...container.HostConfig,
    Binds: container.HostConfig.Binds.toSorted(),
    Cmd: container.Config.Cmd,
    Env: container.Config.Env.filter((entry) => entry.startsWith('ATC_')).toSorted(),
  }).toStrictEqual({
    ReadonlyRootfs: true,
    SecurityOpt: ['no-new-privileges'],
    CapDrop: ['ALL'],
    Tmpfs: {
      '/home/nonroot/.config': 'uid=65532,gid=65532',
      '/run/atc': 'uid=65532,gid=65532',
      '/tmp': 'exec',
    },
    Binds: [
      `${ctx.tree}/registry:/etc/atc-gateway:ro`,
      `${ctx.name}-state:/home/nonroot/.local/state/atc`,
    ].toSorted(),
    PortBindings: { '8414/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] },
    Cmd: [
      'serve',
      '--host',
      '0.0.0.0',
      '--port',
      '8414',
      '--public-url',
      'https://atc.fixture.invalid',
      '--registry',
      '/etc/atc-gateway/registry.json',
      '--state-dir',
      '/home/nonroot/.local/state/atc',
    ],
    Env: [
      'ATC_GATEWAY_STATE_DIR=/home/nonroot/.local/state/atc',
      'ATC_GATEWAY_TOKEN_GEOFFCLOUD=fixture-only',
    ],
  });
});

// The gateway logs each request it answers to stderr and its boot line to stdout; a poll made
// before it listens is refused and leaves no line. Read before the case sends any request of its
// own, the log holds exactly the helper's one answered poll, a 200.
test('it returns from start gateway only once readyz answers 200', async () => {
  const ctx = await setupTest();

  await startGateway(ctx.name, ctx.tree, ctx.gatewayImage);

  const logs = await runChecked(['docker', 'logs', ctx.name]);

  expect({
    stdout: logs.stdout,
    stderr: logs.stderr.replaceAll(/ [0-9.]+ms$/gmu, ' Tms'),
  }).toStrictEqual({
    stdout:
      'atc-gateway: serving https://atc.fixture.invalid/mcp, listening on http://0.0.0.0:8414\n',
    stderr: 'GET /readyz 200 Tms\n',
  });
});
