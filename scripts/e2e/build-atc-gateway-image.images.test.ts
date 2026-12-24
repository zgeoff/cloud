// The gateway image with the Deployment's flags and container security; not the gateway-to-daemon
// transport (the registry's daemon is a dead address) or k3s. Run it through
// scripts/run-atc-gateway-fixture-tests.ts.
import { expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { z } from 'zod';
import { readVersionPin } from '../read-version-pin.ts';
import { createRunID } from '../src/test-utils/create-run-id.ts';
import { readRequiredEnv } from '../src/test-utils/read-required-env.ts';
import { registerDockerCleanup } from '../src/test-utils/register-docker-cleanup.ts';
import { runChecked } from '../src/test-utils/run-checked.ts';
import { startGateway } from '../src/test-utils/start-gateway.ts';
import { waitForReady } from '../src/test-utils/wait-for-ready.ts';

// The registry the gateway reads, whose daemon is a dead address (the gateway serves without
// reaching it), and a state volume owned by the nonroot uid, as fsGroup 65532 leaves the pod's new
// volume. The pinned restic image does the chown.
async function setupTest() {
  const script = 'scripts/src/test-utils/shell/with-fixture-images.sh';
  const gatewayImage = readRequiredEnv('FIXTURE_GATEWAY_IMAGE', script);
  const name = `atc-gw-image-${readRequiredEnv('FIXTURE_RUN', script)}-${createRunID()}`;
  const tree = createTempDir('atc-gw-image-').path;

  const resticImage = await readVersionPin(
    join(import.meta.dir, '../../images/atc-gateway/versions.env'),
    'RESTIC_IMAGE',
  );

  registerDockerCleanup({ containers: [name, `${name}-setup`], volumes: [`${name}-state`] });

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
    resticImage,
    '-c',
    'chown 65532:65532 /s',
  ]);

  const start = () => startGateway(name, tree, gatewayImage);

  return {
    name,
    start,

    // starts the gateway, and returns a GET of a path with a Host header, as status and body
    startServing: async () => {
      await start();

      const published = await runChecked(['docker', 'port', name, '8414/tcp']);

      const port = published.stdout.trim().split(':').at(-1);

      return async (host: string, path: string) => {
        const bodyFile = join(tree, 'body');

        const response = await runChecked([
          'curl',
          '-q',
          '--noproxy',
          '*',
          '-sS',
          '-o',
          bodyFile,
          '-w',
          '%{http_code}',
          '-H',
          `Host: ${host}`,
          `http://127.0.0.1:${port}${path}`,
        ]);

        return { status: response.stdout, body: await readFile(bodyFile, 'utf8') };
      };
    },

    runGateway: (...args: readonly string[]) =>
      runChecked(['docker', 'exec', name, '/usr/local/bin/atc-gateway', ...args]),

    waitUntilReady: () => waitForReady(name, { timeoutMs: 30_000 }),
    parseResourceMetadata: (text: string) =>
      z.record(z.string(), z.unknown()).parse(JSON.parse(text)),

    // the client ID in the output of `auth client add`, which is random
    findClientID: (output: string) =>
      /^Added fixture-client\. Its client ID is (?<id>[A-Za-z0-9]*)$/mu.exec(output)?.groups?.[
        'id'
      ],
  };
}

test('it answers the protected resource metadata on its public Host', async () => {
  const ctx = await setupTest();
  const request = await ctx.startServing();
  const answer = await request('atc.fixture.invalid', '/.well-known/oauth-protected-resource/mcp');

  expect({ ...answer, body: ctx.parseResourceMetadata(answer.body) }).toStrictEqual({
    status: '200',
    body: {
      authorization_servers: ['https://atc.fixture.invalid'],
      bearer_methods_supported: ['header'],
      resource: 'https://atc.fixture.invalid/mcp',
      resource_name: 'atc',
      scopes_supported: ['read', 'message', 'spawn', 'kill', 'transcript', 'widen'],
    },
  });
});

test('it answers healthz on its public Host', async () => {
  const ctx = await setupTest();
  const request = await ctx.startServing();
  const answer = await request('atc.fixture.invalid', '/healthz');

  expect(answer).toStrictEqual({ status: '200', body: '' });
});

test('it answers readyz on its public Host', async () => {
  const ctx = await setupTest();
  const request = await ctx.startServing();
  const answer = await request('atc.fixture.invalid', '/readyz');

  expect(answer).toStrictEqual({ status: '200', body: '' });
});

// the kubelet's probe reaches the pod by its IP, so the probe must set Host
test('it refuses healthz for a foreign Host', async () => {
  const ctx = await setupTest();
  const request = await ctx.startServing();
  const answer = await request('10.42.0.9:8414', '/healthz');

  expect(answer).toStrictEqual({ status: '403', body: '' });
});

test('it refuses the metadata for a foreign Host', async () => {
  const ctx = await setupTest();
  const request = await ctx.startServing();
  const answer = await request('10.42.0.9:8414', '/.well-known/oauth-protected-resource/mcp');

  expect(answer).toStrictEqual({ status: '403', body: '' });
});

test('it runs the gateway process as the nonroot uid', async () => {
  const ctx = await setupTest();

  await ctx.start();

  const top = await runChecked(['docker', 'top', ctx.name, '-eo', 'uid,gid,comm,pid']);

  expect(
    top.stdout
      .trim()
      .split('\n')
      .map((line) => line.trim().split(/\s+/u).slice(0, 3).join(' ')),
  ).toStrictEqual(['UID GID COMMAND', '65532 65532 atc-gateway']);
});

test('it prints the new clients ID when it adds a client', async () => {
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

  const clientID = ctx.findClientID(added.stdout);

  expect(clientID, `no client ID in the add output: ${added.stdout}`).toBeString();

  expect(added).toStrictEqual({
    exitCode: 0,
    stdout: `Added fixture-client. Its client ID is ${clientID}\n`,
    stderr: '',
  });
});

test('it keeps a stored client across a restart', async () => {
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

  const clientID = ctx.findClientID(added.stdout);

  expect(clientID, `no client ID in the add output: ${added.stdout}`).toBeString();

  await runChecked(['docker', 'restart', ctx.name]);

  await ctx.waitUntilReady();

  const clients = await ctx.runGateway('auth', 'client', 'list');

  expect(clients).toStrictEqual({
    exitCode: 0,
    stdout: `${clientID}  fixture-client  https://client.fixture.invalid/callback\n`,
    stderr: '',
  });
});
