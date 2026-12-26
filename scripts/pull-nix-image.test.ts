import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { StubAnswer } from '@zgeoff/testing/bin';
import { createStubBin, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

async function setupTest() {
  const temp = createTempDir('pull-nix-image-');
  const stubDirectory = join(temp.path, 'bin');

  const pin = await Bun.file(join(import.meta.dir, 'nix-image.sh')).text();

  const image = /NIX_IMAGE='(?<image>[^']+)'/u.exec(pin)?.groups?.['image'] ?? '';
  const repository = image.slice(0, image.indexOf(':'));

  // a sleep that returns at once, and records how long the script asked for
  const sleep = createStubBin(stubDirectory, 'sleep', { script: '#!/bin/sh\nexit 0\n' });

  // docker 28's error for a blob's GET that the registry answered with a 5xx, as the nixos-checks
  // job of Main run 51911535596 printed it for a 502 on 2026-12-26
  const formatBlobError = (status: string) =>
    `unknown: failed to copy: httpReadSeeker: failed open: unexpected status from GET request to https://registry-1.docker.io/v2/${repository}/blobs/sha256:971d76ab5fcf5c2cb45d2a2c65b5d67d529ef62414495508a06afab19796a7c1: ${status}`;

  return {
    stubDirectory,
    image,
    repository,
    sleep,
    formatBlobError,
    blob502: formatBlobError('502 Bad Gateway'),

    // Go's error for a GET that reached EOF, to a blob URL whose query holds a signature, as a
    // registry's redirect to its storage gives
    formatDropped: (query: string) =>
      `error pulling image configuration: download failed after attempts=1: Get "https://storage.example/blob?${query}": EOF`,

    // the docker that answers the inspect as docker 29.8.2 does for an image the daemon lacks
    // (2026-12-26), then each pull in turn
    createDocker: (pulls: readonly Omit<StubAnswer, 'args'>[]) =>
      createStubBin(stubDirectory, 'docker', {
        answers: [
          {
            args: ['image', 'inspect', image],
            exitCode: 1,
            stderr: `Error response from daemon: No such image: ${image}\n`,
          },
          ...pulls.map((pull) => ({ ...pull, args: ['pull', image] })),
        ],
      }),

    run: () =>
      runBashScript({
        tempDirectory: temp.path,
        stubDirectory,
        script: join(import.meta.dir, 'pull-nix-image.sh'),
        args: [image],
        commands: ['grep', 'sed'],
        env: {},
      }),
  };
}

test('it pulls nothing when the daemon holds the image', async () => {
  const ctx = await setupTest();

  const docker = createStubBin(ctx.stubDirectory, 'docker', {
    answers: [{ args: ['image', 'inspect', ctx.image] }],
  });

  const result = await ctx.run();

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(docker.readCalls().map((call) => call.argv)).toStrictEqual([
    ['image', 'inspect', ctx.image],
  ]);
});

test.each([
  {
    name: 'a registry 502',
    status: '502 Bad Gateway',
    loggedQuery: undefined,
  },
  {
    name: 'a registry 500',
    status: '500 Internal Server Error',
    loggedQuery: undefined,
  },
  {
    name: 'a dropped connection to a signed URL',
    status: undefined,
    loggedQuery: '<query>',
  },
])('it pulls the image again after $name', async (row) => {
  const ctx = await setupTest();

  const stderr =
    row.status === undefined
      ? ctx.formatDropped('Signature=secret-value&Expires=1')
      : ctx.formatBlobError(row.status);

  const logged = row.loggedQuery === undefined ? stderr : ctx.formatDropped(row.loggedQuery);
  const docker = ctx.createDocker([{ exitCode: 1, stderr: `${stderr}\n` }, {}]);

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: `pull-nix-image: docker pull failed on its transport, try 1 of 4; trying again in 10 s: ${logged}\n`,
  });

  expect(docker.readCalls().map((call) => call.argv)).toStrictEqual([
    ['image', 'inspect', ctx.image],
    ['pull', ctx.image],
    ['pull', ctx.image],
  ]);

  expect(ctx.sleep.readCalls().map((call) => call.argv)).toStrictEqual([['10']]);
});

test('it drops the user info and the query of a URL in any case from what it prints', async () => {
  const ctx = await setupTest();

  const stderr =
    'Get "HTTPS://storage.example/blob?Signature=secret-value": EOF; Get "https://user:secret-value@storage.example/blob": EOF';

  ctx.createDocker([{ exitCode: 1, stderr: `${stderr}\n` }, {}]);

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'pull-nix-image: docker pull failed on its transport, try 1 of 4; trying again in 10 s: Get "HTTPS://storage.example/blob?<query>": EOF; Get "https://<userinfo>@storage.example/blob": EOF\n',
  });
});

test('it fails with docker s status after four transport failures', async () => {
  const ctx = await setupTest();

  const failure = { exitCode: 1, stderr: `${ctx.blob502}\n` };

  ctx.createDocker([failure, failure, failure, failure]);

  const result = await ctx.run();

  const formatRetry = (index: number, delayS: number) =>
    `pull-nix-image: docker pull failed on its transport, try ${index} of 4; trying again in ${delayS} s: ${ctx.blob502}\n`;

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `${formatRetry(1, 10)}${formatRetry(2, 30)}${formatRetry(3, 60)}pull-nix-image: cannot pull ${ctx.image}: ${ctx.blob502}\n`,
  });

  expect(ctx.sleep.readCalls().map((call) => call.argv)).toStrictEqual([['10'], ['30'], ['60']]);
});

// the refusal is docker 28's for a pull it may not make, and the first daemon error docker
// 29.8.2's for a socket with no daemon (2026-12-26); the second is docker 29's wording for a socket
// whose daemon refuses the connection, which holds a transport phrase
test.each([
  {
    name: 'a refusal from the registry',
    formatStderr: (repository: string) =>
      `Error response from daemon: pull access denied for ${repository}, repository does not exist or may require 'docker login': denied: requested access to the resource is denied`,
  },
  {
    name: 'a daemon that does not answer',
    formatStderr: () =>
      'Cannot connect to the Docker daemon at unix:///run/docker.sock. Is the docker daemon running?',
  },
  {
    name: 'a daemon that refuses the connection',
    formatStderr: () =>
      'failed to connect to the docker API at unix:///run/docker.sock; check if the path is correct and if the daemon is running: dial unix /run/docker.sock: connect: connection refused',
  },
  {
    name: 'a transport word inside the quoted request URL',
    formatStderr: () =>
      'Error response from daemon: Head "https://registry-1.docker.io/v2/EOF/manifests/x": manifest unknown',
  },
])('it fails at once, with no second pull, on $name', async (row) => {
  const ctx = await setupTest();

  const stderr = row.formatStderr(ctx.repository);
  const docker = ctx.createDocker([{ exitCode: 1, stderr: `${stderr}\n` }]);

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `pull-nix-image: cannot pull ${ctx.image}: ${stderr}\n`,
  });

  expect(docker.readCalls()).toHaveLength(2);
  expect(ctx.sleep.readCalls()).toStrictEqual([]);
});
