import { expect, test } from 'bun:test';
import { createFakeClock, runClockUntil } from '@zgeoff/testing/clock';
import { publishImage } from './publish-image.ts';
import type { StubPublishDockerScenario } from './src/test-utils/build-stub-publish-docker.ts';
import { buildStubPublishDocker } from './src/test-utils/build-stub-publish-docker.ts';
import type { StubCall } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

function setupTest() {
  const clock = createFakeClock();
  const calls: StubCall[] = [];
  const summary: string[] = [];
  const outputs: string[] = [];
  const githubEnv: string[] = [];
  const errors: string[] = [];

  interface PublishSetup {
    readonly docker: Omit<StubPublishDockerScenario, 'elapse'>;
    readonly versions?: string;
    readonly env?: Readonly<Record<string, string>>;
  }

  const run = async (args: readonly string[], setup: PublishSetup) => {
    const docker = buildStubPublishDocker({ ...setup.docker, elapse: clock.advance });
    const stub = buildStubRunner(docker.answer);

    const publishing = publishImage(
      {
        env: {
          GH_TOKEN: 'dummy-token',
          GITHUB_ACTOR: 'octocat',
          GITHUB_OUTPUT: 'output',
          GITHUB_SHA: '0123456789abcdef0123456789abcdef01234567',
          GITHUB_STEP_SUMMARY: 'summary',
          GITHUB_ENV: 'github-env',
          PUBLISH_DEADLINE_MS: '3600000',
          ...setup.env,
        },
        run: stub.run,
        readText: () =>
          Promise.resolve(
            setup.versions ??
              'PEPYS_RELEASE=v0.4.0\nGATEWAY_IMAGE_TAG=2.27.0\nBACKUP_IMAGE_TAG=2.24.0-r2\n',
          ),
        appendText: (path, text) => {
          ({ output: outputs, 'github-env': githubEnv }[path] ?? summary).push(text);

          return Promise.resolve();
        },
        printErr: (text) => {
          errors.push(text);
        },
        clock,
      },
      args,
    );

    let settled = false;

    const watch = (async () => {
      await publishing;

      settled = true;
    })();

    await runClockUntil(clock, () => settled, { maxMs: 3_600_000 });
    await watch;

    calls.push(...stub.calls);

    return publishing;
  };

  return { clock, calls, summary, outputs, githubEnv, errors, run };
}

test('it tags the kept image with the commit, pushes it and outputs its reference with the digest', async () => {
  const ctx = setupTest();
  const ref = 'ghcr.io/zgeoff/cloud-files:0123456789abcdef0123456789abcdef01234567';

  const exitCode = await ctx.run(['files'], {
    docker: { localImages: ['cloud/files-image'], pushedDigest: `sha256:${'1'.repeat(64)}` },
  });

  expect(exitCode).toBe(0);

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([
    ['docker', 'login', 'ghcr.io', '-u', 'octocat', '--password-stdin'],
    ['docker', 'manifest', 'inspect', ref],
    ['docker', 'tag', 'cloud/files-image', ref],
    ['docker', 'push', ref],
    ['docker', 'inspect', '--format', '{{index .RepoDigests 0}}', ref],
  ]);

  expect(ctx.calls[0]?.stdin).toBe('dummy-token');

  expect(ctx.summary).toStrictEqual([
    `${ref}: ghcr.io/zgeoff/cloud-files@sha256:${'1'.repeat(64)}\n`,
  ]);

  expect(ctx.outputs).toStrictEqual([`image=${ref}@sha256:${'1'.repeat(64)}\n`]);
  expect(ctx.errors).toStrictEqual([]);
});

test('it names the pepys tag by the pinned release and the first 12 digits of the commit', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['pepys'], {
    docker: { localImages: ['cloud/pepys-image'], pushedDigest: `sha256:${'1'.repeat(64)}` },
  });

  expect(exitCode).toBe(0);

  expect(ctx.calls[2]?.argv).toStrictEqual([
    'docker',
    'tag',
    'cloud/pepys-image',
    'ghcr.io/zgeoff/cloud-pepys:0.4.0-0123456789ab',
  ]);
});

test('it skips a published tag, pushes nothing and outputs the digest the registry holds', async () => {
  const ctx = setupTest();
  const ref = 'ghcr.io/zgeoff/cloud-agent-image:0123456789abcdef0123456789abcdef01234567';

  const exitCode = await ctx.run(['agent'], {
    docker: {
      localImages: ['cloud/agent-image'],
      pushedDigest: `sha256:${'1'.repeat(64)}`,
      published: { [ref]: `sha256:${'3'.repeat(64)}` },
    },
  });

  expect(exitCode).toBe(0);
  expect(ctx.calls.map((call) => call.argv[1])).toStrictEqual(['login', 'manifest', 'buildx']);
  expect(ctx.summary).toStrictEqual([`${ref}: already published, not replaced\n`]);
  expect(ctx.outputs).toStrictEqual([`image=${ref}@sha256:${'3'.repeat(64)}\n`]);
});

test('it reads the digest of a published tag again after the registry drops the connection', async () => {
  const ctx = setupTest();
  const ref = 'ghcr.io/zgeoff/cloud-agent-image:0123456789abcdef0123456789abcdef01234567';

  const exitCode = await ctx.run(['agent'], {
    docker: {
      localImages: ['cloud/agent-image'],
      pushedDigest: `sha256:${'1'.repeat(64)}`,
      published: { [ref]: `sha256:${'3'.repeat(64)}` },
      dropped: { imagetools: 1 },
    },
  });

  expect(exitCode).toBe(0);

  expect(ctx.calls.map((call) => call.argv[1])).toStrictEqual([
    'login',
    'manifest',
    'buildx',
    'buildx',
  ]);

  expect(ctx.clock.delays).toStrictEqual([5000]);

  expect(ctx.errors).toStrictEqual([
    `docker buildx imagetools failed (failed to do request: Head "https://ghcr.io/v2/zgeoff/cloud-agent-image/blobs/sha256:${'0'.repeat(64)}": EOF); try 2 of 4 in 5 s\n`,
  ]);

  expect(ctx.outputs).toStrictEqual([`image=${ref}@sha256:${'3'.repeat(64)}\n`]);
});

test('it logs in again with the same token after the registry drops the connection', async () => {
  const ctx = setupTest();
  const ref = 'ghcr.io/zgeoff/cloud-files:0123456789abcdef0123456789abcdef01234567';

  const exitCode = await ctx.run(['files'], {
    docker: {
      localImages: ['cloud/files-image'],
      pushedDigest: `sha256:${'1'.repeat(64)}`,
      dropped: { login: 1 },
    },
  });

  expect(exitCode).toBe(0);

  expect(
    ctx.calls.filter((call) => call.argv[1] === 'login').map((call) => call.stdin),
  ).toStrictEqual(['dummy-token', 'dummy-token']);

  expect(ctx.clock.delays).toStrictEqual([5000]);

  expect(ctx.errors).toStrictEqual([
    'docker login ghcr.io failed (failed to do request: Head "https://ghcr.io/v2/": EOF); try 2 of 4 in 5 s\n',
  ]);

  expect(ctx.outputs).toStrictEqual([`image=${ref}@sha256:${'1'.repeat(64)}\n`]);
});

test('it stops without a push on a lookup it cannot read after four tries', async () => {
  const ctx = setupTest();
  const ref = 'ghcr.io/zgeoff/cloud-boxxy:0123456789abcdef0123456789abcdef01234567';
  const eof = `failed to do request: Head "https://ghcr.io/v2/zgeoff/cloud-boxxy/blobs/sha256:${'0'.repeat(64)}": EOF`;

  const exitCode = await ctx.run(['boxxy'], {
    docker: {
      localImages: ['cloud/boxxy-image'],
      pushedDigest: `sha256:${'1'.repeat(64)}`,
      dropped: { manifest: 4 },
    },
  });

  expect(exitCode).toBe(1);

  expect(ctx.calls.map((call) => call.argv[1])).toStrictEqual([
    'login',
    'manifest',
    'manifest',
    'manifest',
    'manifest',
  ]);

  expect(ctx.clock.delays).toStrictEqual([5000, 10_000, 15_000]);

  expect(ctx.errors).toStrictEqual([
    `docker manifest inspect failed (${eof}); try 2 of 4 in 5 s\n`,
    `docker manifest inspect failed (${eof}); try 3 of 4 in 10 s\n`,
    `docker manifest inspect failed (${eof}); try 4 of 4 in 15 s\n`,
    `cannot tell whether ${ref} exists: ${eof}\n`,
  ]);

  expect(ctx.summary).toStrictEqual([]);
  expect(ctx.outputs).toStrictEqual([]);
});

test('it pushes again after the registry drops the connection, within what is left of the budget', async () => {
  const ctx = setupTest();
  const ref = 'ghcr.io/zgeoff/cloud-agent-image:0123456789abcdef0123456789abcdef01234567';

  const exitCode = await ctx.run(['agent'], {
    docker: {
      localImages: ['cloud/agent-image'],
      pushedDigest: `sha256:${'1'.repeat(64)}`,
      dropped: { push: 1 },
    },
  });

  expect(exitCode).toBe(0);

  expect(
    ctx.calls.filter((call) => call.argv[1] === 'push').map((call) => call.options.timeoutMs),
  ).toStrictEqual([600_000, 595_000]);

  expect(ctx.clock.delays).toStrictEqual([5000]);

  expect(ctx.errors).toStrictEqual([
    `docker push ${ref} failed (failed to do request: Head "https://ghcr.io/v2/zgeoff/cloud-agent-image/blobs/sha256:${'0'.repeat(64)}": EOF); try 2 of 4 in 5 s\n`,
  ]);

  expect(ctx.outputs).toStrictEqual([`image=${ref}@sha256:${'1'.repeat(64)}\n`]);
});

test('it fails without an output when every push fails, waiting longer before each try', async () => {
  const ctx = setupTest();
  const ref = 'ghcr.io/zgeoff/cloud-files:0123456789abcdef0123456789abcdef01234567';
  const eof = `failed to do request: Head "https://ghcr.io/v2/zgeoff/cloud-files/blobs/sha256:${'0'.repeat(64)}": EOF`;

  const exitCode = await ctx.run(['files'], {
    docker: {
      localImages: ['cloud/files-image'],
      pushedDigest: `sha256:${'1'.repeat(64)}`,
      dropped: { push: 4 },
    },
  });

  expect(exitCode).toBe(1);

  expect(ctx.calls.map((call) => call.argv[1])).toStrictEqual([
    'login',
    'manifest',
    'tag',
    'push',
    'push',
    'push',
    'push',
  ]);

  expect(ctx.clock.delays).toStrictEqual([5000, 10_000, 15_000]);

  expect(ctx.errors).toStrictEqual([
    `docker push ${ref} failed (${eof}); try 2 of 4 in 5 s\n`,
    `docker push ${ref} failed (${eof}); try 3 of 4 in 10 s\n`,
    `docker push ${ref} failed (${eof}); try 4 of 4 in 15 s\n`,
    `${eof}\n`,
  ]);

  expect(ctx.summary).toStrictEqual([]);
  expect(ctx.outputs).toStrictEqual([]);
});

test("it stops a hung push at the image's 10-minute budget and tries no more", async () => {
  const ctx = setupTest();
  const ref = 'ghcr.io/zgeoff/cloud-files:0123456789abcdef0123456789abcdef01234567';

  const exitCode = await ctx.run(['files'], {
    docker: {
      localImages: ['cloud/files-image'],
      pushedDigest: `sha256:${'1'.repeat(64)}`,
      hungPushes: 1,
    },
  });

  expect(exitCode).toBe(143);

  expect(
    ctx.calls.filter((call) => call.argv[1] === 'push').map((call) => call.options.timeoutMs),
  ).toStrictEqual([600_000]);

  expect(ctx.clock.now()).toBe(600_000);
  expect(ctx.clock.delays).toStrictEqual([]);

  expect(ctx.errors).toStrictEqual([
    `docker push ${ref} failed (it ran until the publish deadline), and the publish deadline leaves no time for another try\n`,
  ]);

  expect(ctx.outputs).toStrictEqual([]);
});

test("it stops a hung push at the job's deadline when that comes before the image's budget", async () => {
  const ctx = setupTest();
  const ref = 'ghcr.io/zgeoff/cloud-files:0123456789abcdef0123456789abcdef01234567';

  const exitCode = await ctx.run(['files'], {
    docker: {
      localImages: ['cloud/files-image'],
      pushedDigest: `sha256:${'1'.repeat(64)}`,
      hungPushes: 1,
    },
    env: { PUBLISH_DEADLINE_MS: '120000' },
  });

  expect(exitCode).toBe(143);

  expect(ctx.calls.map((call) => [call.argv[1], call.options.timeoutMs])).toStrictEqual([
    ['login', 120_000],
    ['manifest', 120_000],
    ['tag', undefined],
    ['push', 120_000],
  ]);

  expect(ctx.clock.now()).toBe(120_000);

  expect(ctx.errors).toStrictEqual([
    `docker push ${ref} failed (it ran until the publish deadline), and the publish deadline leaves no time for another try\n`,
  ]);
});

test("it refuses to start once the job's deadline has passed, before any docker call", async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['files'], {
    docker: { localImages: ['cloud/files-image'], pushedDigest: `sha256:${'1'.repeat(64)}` },
    env: { PUBLISH_DEADLINE_MS: '0' },
  });

  expect(exitCode).toBe(1);

  expect(ctx.errors).toStrictEqual([
    "the store-images job's publish budget ran out before ghcr.io/zgeoff/cloud-files:0123456789abcdef0123456789abcdef01234567\n",
  ]);

  expect(ctx.calls).toStrictEqual([]);
});

test('it starts the job deadline 14 minutes on when it is the first publish step of the job', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['files'], {
    docker: { localImages: ['cloud/files-image'], pushedDigest: `sha256:${'1'.repeat(64)}` },
    env: { PUBLISH_DEADLINE_MS: '' },
  });

  expect(exitCode).toBe(0);
  expect(ctx.githubEnv).toStrictEqual(['PUBLISH_DEADLINE_MS=840000\n']);

  expect(
    ctx.calls.filter((call) => call.argv[1] === 'push').map((call) => call.options.timeoutMs),
  ).toStrictEqual([600_000]);
});

test('it keeps the job deadline that an earlier publish step started', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['files'], {
    docker: { localImages: ['cloud/files-image'], pushedDigest: `sha256:${'1'.repeat(64)}` },
    env: { PUBLISH_DEADLINE_MS: '3600000' },
  });

  expect(exitCode).toBe(0);
  expect(ctx.githubEnv).toStrictEqual([]);
});

test.each([
  [{ PUBLISH_DEADLINE_MS: 'soon' }, 1, 'PUBLISH_DEADLINE_MS must be epoch milliseconds: soon\n'],
  [{ GITHUB_ENV: '' }, 2, 'publish-image: set GITHUB_ENV, as the workflow sets it\n'],
])('it refuses %p before any docker call', async (env, code, error) => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['files'], {
    docker: { localImages: ['cloud/files-image'], pushedDigest: `sha256:${'1'.repeat(64)}` },
    env,
  });

  expect(exitCode).toBe(code);
  expect(ctx.errors).toStrictEqual([error]);
  expect(ctx.calls).toStrictEqual([]);
});

test('it requires the output file', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['files'], {
    docker: { localImages: ['cloud/files-image'], pushedDigest: `sha256:${'1'.repeat(64)}` },
    env: { GITHUB_OUTPUT: '' },
  });

  expect(exitCode).toBe(2);
  expect(ctx.errors).toStrictEqual(['publish-image: set GITHUB_OUTPUT, as the workflow sets it\n']);
  expect(ctx.calls).toStrictEqual([]);
});

test('it refuses a commit that is not a full hash, before any docker call', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['files'], {
    docker: { localImages: ['cloud/files-image'], pushedDigest: `sha256:${'1'.repeat(64)}` },
    env: { GITHUB_SHA: '0123456' },
  });

  expect(exitCode).toBe(1);
  expect(ctx.errors).toStrictEqual(['GITHUB_SHA must be a full commit hash: 0123456\n']);
  expect(ctx.calls).toStrictEqual([]);
});

test('it requires the token', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['files'], {
    docker: { localImages: ['cloud/files-image'], pushedDigest: `sha256:${'1'.repeat(64)}` },
    env: { GH_TOKEN: '' },
  });

  expect(exitCode).toBe(2);
  expect(ctx.errors).toStrictEqual(['publish-image: set GH_TOKEN, as the workflow sets it\n']);
  expect(ctx.calls).toStrictEqual([]);
});

test('it refuses an image it does not know', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['nixie'], {
    docker: { localImages: [], pushedDigest: `sha256:${'1'.repeat(64)}` },
  });

  expect(exitCode).toBe(2);

  expect(ctx.errors).toStrictEqual([
    'usage: publish-image.ts <agent|files|boxxy|pepys|gateway|gateway-backup>\n',
  ]);
});

test('it refuses a pepys release pin that is not a version', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['pepys'], {
    docker: { localImages: ['cloud/pepys-image'], pushedDigest: `sha256:${'1'.repeat(64)}` },
    versions: 'PEPYS_RELEASE=latest\n',
  });

  expect(exitCode).toBe(1);
  expect(ctx.errors).toStrictEqual(['PEPYS_RELEASE must be v<major>.<minor>.<patch>: latest\n']);
  expect(ctx.calls).toStrictEqual([]);
});

test.each([
  ['gateway', 'cloud/atc-gateway-image', 'ghcr.io/zgeoff/atc-gateway:2.27.0'],
  [
    'gateway-backup',
    'cloud/atc-gateway-backup-image',
    'ghcr.io/zgeoff/atc-gateway-backup:2.24.0-r2',
  ],
])('it pushes the kept %s image under the tag that versions.env pins', async (kind, local, ref) => {
  const ctx = setupTest();

  const exitCode = await ctx.run([kind], {
    docker: { localImages: [local], pushedDigest: `sha256:${'1'.repeat(64)}` },
  });

  expect(exitCode).toBe(0);
  expect(ctx.calls[2]?.argv).toStrictEqual(['docker', 'tag', local, ref]);
  expect(ctx.outputs).toStrictEqual([`image=${ref}@sha256:${'1'.repeat(64)}\n`]);
});

test('it fails without a push when the kept image is missing', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['gateway'], {
    docker: { localImages: [], pushedDigest: `sha256:${'1'.repeat(64)}` },
  });

  expect(exitCode).toBe(1);
  expect(ctx.calls.map((call) => call.argv[1])).toStrictEqual(['login', 'manifest', 'tag']);

  expect(ctx.errors).toStrictEqual([
    'Error response from daemon: No such image: cloud/atc-gateway-image:latest\n',
  ]);
});
