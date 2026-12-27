import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { createStubPullDocker, formatStubPullError } from './create-stub-pull-docker.ts';

function setupTest() {
  const directory = join(createTempDir('create-stub-pull-docker-').path, 'bin');

  return {
    directory,
    docker: (args: readonly string[]) =>
      run([join(directory, 'docker'), ...args], { env: { PATH: `${directory}:/usr/bin:/bin` } }),
  };
}

test('it holds no image', async () => {
  const ctx = setupTest();

  createStubPullDocker(ctx.directory);

  const result = await ctx.docker(['image', 'inspect', '--format', '{{.Id}}', 'example/base:1']);

  expect(result).toMatchObject({
    exitCode: 1,
    stderr: 'Error response from daemon: No such image: example/base:1\n',
  });
});

test('it fails the pulls of an image that it is given, then pulls it', async () => {
  const ctx = setupTest();

  createStubPullDocker(ctx.directory, { failedPulls: { 'example/base:1': 2 } });

  const results = [];

  for (const image of ['example/base:1', 'example/other:1', 'example/base:1', 'example/base:1']) {
    const result = await ctx.docker(['pull', '--quiet', image]);

    results.push({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr });
  }

  expect(results).toStrictEqual([
    { exitCode: 1, stdout: '', stderr: `${formatStubPullError('example/base:1')}\n` },
    { exitCode: 0, stdout: 'example/other:1\n', stderr: '' },
    { exitCode: 1, stdout: '', stderr: `${formatStubPullError('example/base:1')}\n` },
    { exitCode: 0, stdout: 'example/base:1\n', stderr: '' },
  ]);
});

test.each([
  [['build', '-q', '-t', 'x', '.'], { exitCode: 0, stdout: `sha256:${'b'.repeat(64)}\n` }],
  [['rmi', '-f', 'x'], { exitCode: 0, stdout: '' }],
  [['run', 'x'], { exitCode: 97, stdout: '' }],
])('it answers docker %j', async (args, expected) => {
  const ctx = setupTest();

  createStubPullDocker(ctx.directory);

  const result = await ctx.docker(args);

  expect(result).toMatchObject(expected);
});

test.each([
  [
    'restic/restic:0.18.1@sha256:39d9',
    'Error response from daemon: failed to resolve reference "docker.io/restic/restic:0.18.1@sha256:39d9": failed to do request: Head "https://registry-1.docker.io/v2/restic/restic/manifests/sha256:39d9": dial tcp 184.195.94.126:443: i/o timeout',
  ],
  [
    'alpine:3',
    'Error response from daemon: failed to resolve reference "docker.io/library/alpine:3": failed to do request: Head "https://registry-1.docker.io/v2/library/alpine/manifests/3": dial tcp 184.195.94.126:443: i/o timeout',
  ],
  [
    'gcr.io/distroless/cc-debian12:nonroot@sha256:9dac',
    'Error response from daemon: failed to resolve reference "gcr.io/distroless/cc-debian12:nonroot@sha256:9dac": failed to do request: Head "https://gcr.io/v2/distroless/cc-debian12/manifests/sha256:9dac": dial tcp 184.195.94.126:443: i/o timeout',
  ],
])('it words the failed pull of %s as docker does', (image, expected) => {
  expect(formatStubPullError(image)).toBe(expected);
});
