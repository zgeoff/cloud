import { expect, test } from 'bun:test';
import { buildStubPublishDocker } from './build-stub-publish-docker.ts';
import { buildStubRunner } from './build-stub-runner.ts';

test('it logs in with a token on stdin, and refuses a login without one as docker does', async () => {
  const stub = buildStubRunner(
    buildStubPublishDocker({ localImages: [], pushedDigest: 'sha256:1' }).answer,
  );

  const argv = ['docker', 'login', 'ghcr.io', '-u', 'octocat', '--password-stdin'];

  const withToken = await stub.run(argv, { stdin: Buffer.from('dummy-token') });
  const withoutToken = await stub.run(argv);

  expect([withToken, withoutToken]).toStrictEqual([
    {
      exitCode: 0,
      stdout: Buffer.from('Login Succeeded\n'),
      stderr: Buffer.from(''),
      timedOut: false,
    },
    {
      exitCode: 1,
      stdout: Buffer.from(''),
      stderr: Buffer.from('Error: Cannot perform an interactive login from a non TTY device\n'),
      timedOut: false,
    },
  ]);
});

test('it answers a manifest lookup and a digest read from the published tags', async () => {
  const stub = buildStubRunner(
    buildStubPublishDocker({
      localImages: [],
      pushedDigest: 'sha256:1',
      published: { 'ghcr.io/zgeoff/cloud-files:a': `sha256:${'2'.repeat(64)}` },
    }).answer,
  );

  const published = await stub.run([
    'docker',
    'manifest',
    'inspect',
    'ghcr.io/zgeoff/cloud-files:a',
  ]);

  const missing = await stub.run(['docker', 'manifest', 'inspect', 'ghcr.io/zgeoff/cloud-files:b']);

  const digest = await stub.run([
    'docker',
    'buildx',
    'imagetools',
    'inspect',
    '--format',
    '{{.Manifest.Digest}}',
    'ghcr.io/zgeoff/cloud-files:a',
  ]);

  expect([published, missing, digest]).toStrictEqual([
    {
      exitCode: 0,
      stdout: Buffer.from(`{"schemaVersion":2,"digest":"sha256:${'2'.repeat(64)}"}\n`),
      stderr: Buffer.from(''),
      timedOut: false,
    },
    {
      exitCode: 1,
      stdout: Buffer.from(''),
      stderr: Buffer.from('no such manifest: ghcr.io/zgeoff/cloud-files:b\n'),
      timedOut: false,
    },
    {
      exitCode: 0,
      stdout: Buffer.from(`sha256:${'2'.repeat(64)}\n`),
      stderr: Buffer.from(''),
      timedOut: false,
    },
  ]);
});

test('it pushes only a tagged local image, then names its digest', async () => {
  const stub = buildStubRunner(
    buildStubPublishDocker({
      localImages: ['cloud/files-image'],
      pushedDigest: `sha256:${'3'.repeat(64)}`,
    }).answer,
  );

  const ref = 'ghcr.io/zgeoff/cloud-files:a';

  const untagged = await stub.run(['docker', 'push', ref]);
  const unknownTag = await stub.run(['docker', 'tag', 'cloud/missing-image', ref]);
  const tagged = await stub.run(['docker', 'tag', 'cloud/files-image', ref]);
  const pushed = await stub.run(['docker', 'push', ref]);

  const inspected = await stub.run([
    'docker',
    'inspect',
    '--format',
    '{{index .RepoDigests 0}}',
    ref,
  ]);

  expect([untagged, unknownTag, tagged, pushed, inspected]).toStrictEqual([
    {
      exitCode: 1,
      stdout: Buffer.from(''),
      stderr: Buffer.from(`An image does not exist locally with the tag: ${ref}\n`),
      timedOut: false,
    },
    {
      exitCode: 1,
      stdout: Buffer.from(''),
      stderr: Buffer.from(
        'Error response from daemon: No such image: cloud/missing-image:latest\n',
      ),
      timedOut: false,
    },
    { exitCode: 0, stdout: Buffer.from(''), stderr: Buffer.from(''), timedOut: false },
    {
      exitCode: 0,
      stdout: Buffer.from(`a: digest: sha256:${'3'.repeat(64)} size: 1609\n`),
      stderr: Buffer.from(''),
      timedOut: false,
    },
    {
      exitCode: 0,
      stdout: Buffer.from(`ghcr.io/zgeoff/cloud-files@sha256:${'3'.repeat(64)}\n`),
      stderr: Buffer.from(''),
      timedOut: false,
    },
  ]);
});

test('it drops the first calls of a kind with the EOF ghcr.io gave, then answers', async () => {
  const stub = buildStubRunner(
    buildStubPublishDocker({
      localImages: [],
      pushedDigest: 'sha256:1',
      dropped: { manifest: 1 },
    }).answer,
  );

  const argv = ['docker', 'manifest', 'inspect', 'ghcr.io/zgeoff/cloud-files:a'];

  const dropped = await stub.run(argv);
  const answered = await stub.run(argv);

  expect([dropped, answered]).toStrictEqual([
    {
      exitCode: 1,
      stdout: Buffer.from(''),
      stderr: Buffer.from(
        `failed to do request: Head "https://ghcr.io/v2/zgeoff/cloud-files/blobs/sha256:${'0'.repeat(64)}": EOF\n`,
      ),
      timedOut: false,
    },
    {
      exitCode: 1,
      stdout: Buffer.from(''),
      stderr: Buffer.from('no such manifest: ghcr.io/zgeoff/cloud-files:a\n'),
      timedOut: false,
    },
  ]);
});

test('it drops only a well-formed push of a tagged image, and leaves the rest to the runner', async () => {
  const ref = 'ghcr.io/zgeoff/cloud-files:a';

  const stub = buildStubRunner(
    buildStubPublishDocker({
      localImages: ['cloud/files-image'],
      pushedDigest: 'sha256:1',
      dropped: { push: 1 },
    }).answer,
  );

  const malformed = await stub.run(['docker', 'push', '--all-tags', ref]);
  const untagged = await stub.run(['docker', 'push', ref]);

  await stub.run(['docker', 'tag', 'cloud/files-image', ref]);

  const dropped = await stub.run(['docker', 'push', ref]);

  expect([malformed, untagged, dropped]).toStrictEqual([
    {
      exitCode: 97,
      stdout: Buffer.from(''),
      stderr: Buffer.from(`unexpected: ["docker","push","--all-tags","${ref}"]\n`),
      timedOut: false,
    },
    {
      exitCode: 1,
      stdout: Buffer.from(''),
      stderr: Buffer.from(`An image does not exist locally with the tag: ${ref}\n`),
      timedOut: false,
    },
    {
      exitCode: 1,
      stdout: Buffer.from(''),
      stderr: Buffer.from(
        `failed to do request: Head "https://ghcr.io/v2/zgeoff/cloud-files/blobs/sha256:${'0'.repeat(64)}": EOF\n`,
      ),
      timedOut: false,
    },
  ]);
});

test('it hangs a push until its timeout, moving time on by that timeout', async () => {
  const elapsed: number[] = [];
  const ref = 'ghcr.io/zgeoff/cloud-files:a';

  const stub = buildStubRunner(
    buildStubPublishDocker({
      localImages: ['cloud/files-image'],
      pushedDigest: 'sha256:1',
      hungPushes: 1,
      elapse: (durationMs) => {
        elapsed.push(durationMs);
      },
    }).answer,
  );

  await stub.run(['docker', 'tag', 'cloud/files-image', ref]);

  const hung = await stub.run(['docker', 'push', ref], { timeoutMs: 600_000 });

  expect({ hung, elapsed }).toStrictEqual({
    hung: { exitCode: 143, stdout: Buffer.from(''), stderr: Buffer.from(''), timedOut: true },
    elapsed: [600_000],
  });
});

test('it leaves a docker command it does not know to the runner, which refuses it', async () => {
  const stub = buildStubRunner(
    buildStubPublishDocker({ localImages: [], pushedDigest: 'sha256:1' }).answer,
  );

  const refused = await stub.run(['docker', 'rmi', 'cloud/files-image']);

  expect(refused).toStrictEqual({
    exitCode: 97,
    stdout: Buffer.from(''),
    stderr: Buffer.from('unexpected: ["docker","rmi","cloud/files-image"]\n'),
    timedOut: false,
  });
});
