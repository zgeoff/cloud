import { expect, test } from 'bun:test';
import { publishImage } from './publish-image.ts';
import type { StubAnswer, StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

function setupTest() {
  let lookup: StubAnswer | undefined;
  let pushes: StubAnswer[] = [];
  let versions = 'PEPYS_RELEASE=v0.4.0\nGATEWAY_IMAGE_TAG=2.27.0\nBACKUP_IMAGE_TAG=2.24.0-r2\n';
  const commit = '0123456789abcdef0123456789abcdef01234567';
  const digest = `sha256:${'1'.repeat(64)}`;
  const missing = { exitCode: 1, stderr: 'manifest unknown' };
  const summary: string[] = [];
  const outputs: string[] = [];
  const errors: string[] = [];
  const waitsMs: number[] = [];

  const answers: StubHandler = (call) => {
    const [, verb] = call.argv;

    if (verb === 'manifest') {
      return lookup ?? missing;
    }

    if (verb === 'push') {
      return pushes.shift() ?? {};
    }

    if (verb === 'buildx') {
      return { stdout: `${digest}\n` };
    }

    if (verb === 'inspect') {
      return { stdout: `${call.argv[4]?.split(':')[0] ?? ''}@${digest}\n` };
    }

    return {};
  };

  const stub = buildStubRunner(answers);

  const run = (args: readonly string[], env: Readonly<Record<string, string>> = {}) =>
    publishImage(
      {
        env: {
          GH_TOKEN: 'dummy-token',
          GITHUB_ACTOR: 'octocat',
          GITHUB_OUTPUT: 'output',
          GITHUB_SHA: commit,
          GITHUB_STEP_SUMMARY: 'summary',
          ...env,
        },
        run: stub.run,
        readText: () => Promise.resolve(versions),
        appendText: (path, text) => {
          (path === 'output' ? outputs : summary).push(text);

          return Promise.resolve();
        },
        printErr: (text) => {
          errors.push(text);
        },
        wait: (delayMs) => {
          waitsMs.push(delayMs);

          return Promise.resolve();
        },
      },
      args,
    );

  return {
    stub,
    summary,
    outputs,
    errors,
    waitsMs,
    run,
    commit,
    digest,
    setLookup: (answer: StubAnswer) => {
      lookup = answer;
    },
    setPushes: (pushAnswers: readonly StubAnswer[]) => {
      pushes = [...pushAnswers];
    },
    setVersions: (text: string) => {
      versions = text;
    },
  };
}

test('it tags the kept image with the commit, pushes it and outputs its reference with the digest', async () => {
  const ctx = setupTest();
  const ref = `ghcr.io/zgeoff/cloud-files:${ctx.commit}`;

  const exitCode = await ctx.run(['files']);

  expect(exitCode).toBe(0);

  expect(ctx.stub.calls.map((call) => call.argv)).toStrictEqual([
    ['docker', 'login', 'ghcr.io', '-u', 'octocat', '--password-stdin'],
    ['docker', 'manifest', 'inspect', ref],
    ['docker', 'tag', 'cloud/files-image', ref],
    ['docker', 'push', ref],
    ['docker', 'inspect', '--format', '{{index .RepoDigests 0}}', ref],
  ]);

  expect(ctx.stub.calls[0]?.stdin).toBe('dummy-token');
  expect(ctx.summary).toStrictEqual([`${ref}: ghcr.io/zgeoff/cloud-files@${ctx.digest}\n`]);
  expect(ctx.outputs).toStrictEqual([`image=${ref}@${ctx.digest}\n`]);
  expect(ctx.errors).toStrictEqual([]);
});

test('it names the pepys tag by the pinned release and the first 12 digits of the commit', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['pepys']);

  expect(exitCode).toBe(0);

  expect(ctx.stub.calls[2]?.argv).toStrictEqual([
    'docker',
    'tag',
    'cloud/pepys-image',
    'ghcr.io/zgeoff/cloud-pepys:0.4.0-0123456789ab',
  ]);
});

test('it skips a published tag, pushes nothing and outputs the digest the registry holds', async () => {
  const ctx = setupTest();

  ctx.setLookup({ stdout: '{"digest":"sha256:3333"}' });

  const ref = `ghcr.io/zgeoff/cloud-agent-image:${ctx.commit}`;

  const exitCode = await ctx.run(['agent']);

  expect(exitCode).toBe(0);
  expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual(['login', 'manifest', 'buildx']);
  expect(ctx.summary).toStrictEqual([`${ref}: already published, not replaced\n`]);
  expect(ctx.outputs).toStrictEqual([`image=${ref}@${ctx.digest}\n`]);
});

test('it stops without a push on a lookup it cannot read after four tries', async () => {
  const ctx = setupTest();

  ctx.setLookup({ exitCode: 1, stderr: 'dial tcp: lookup ghcr.io: no such host' });

  const ref = `ghcr.io/zgeoff/cloud-boxxy:${ctx.commit}`;

  const exitCode = await ctx.run(['boxxy']);

  expect(exitCode).toBe(1);

  expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual([
    'login',
    'manifest',
    'manifest',
    'manifest',
    'manifest',
  ]);

  expect(ctx.errors).toStrictEqual([
    'docker manifest inspect failed, try 2 of 4: dial tcp: lookup ghcr.io: no such host\n',
    'docker manifest inspect failed, try 3 of 4: dial tcp: lookup ghcr.io: no such host\n',
    'docker manifest inspect failed, try 4 of 4: dial tcp: lookup ghcr.io: no such host\n',
    `cannot tell whether ${ref} exists: dial tcp: lookup ghcr.io: no such host\n`,
  ]);

  expect(ctx.summary).toStrictEqual([]);
  expect(ctx.outputs).toStrictEqual([]);
});

test('it pushes again after the registry drops the connection, and outputs the pushed digest', async () => {
  const ctx = setupTest();
  const ref = `ghcr.io/zgeoff/cloud-agent-image:${ctx.commit}`;

  ctx.setPushes([
    {
      exitCode: 1,
      stderr: `failed to do request: Head "https://ghcr.io/v2/zgeoff/cloud-agent-image/blobs/sha256:${'3'.repeat(64)}": EOF\n`,
    },
  ]);

  const exitCode = await ctx.run(['agent']);

  expect(exitCode).toBe(0);

  expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual([
    'login',
    'manifest',
    'tag',
    'push',
    'push',
    'inspect',
  ]);

  expect(ctx.waitsMs).toStrictEqual([5000]);

  expect(ctx.errors).toStrictEqual([
    `docker push ${ref} failed, try 2 of 4: failed to do request: Head "https://ghcr.io/v2/zgeoff/cloud-agent-image/blobs/sha256:${'3'.repeat(64)}": EOF\n`,
  ]);

  expect(ctx.outputs).toStrictEqual([`image=${ref}@${ctx.digest}\n`]);
});

test('it fails without an output when every push fails, waiting longer before each try', async () => {
  const ctx = setupTest();

  ctx.setPushes([
    { exitCode: 1, stderr: 'EOF' },
    { exitCode: 1, stderr: 'EOF' },
    { exitCode: 1, stderr: 'EOF' },
    { exitCode: 1, stderr: 'EOF' },
  ]);

  const ref = `ghcr.io/zgeoff/cloud-files:${ctx.commit}`;

  const exitCode = await ctx.run(['files']);

  expect(exitCode).toBe(1);

  expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual([
    'login',
    'manifest',
    'tag',
    'push',
    'push',
    'push',
    'push',
  ]);

  expect(ctx.waitsMs).toStrictEqual([5000, 10_000, 15_000]);

  expect(ctx.errors).toStrictEqual([
    `docker push ${ref} failed, try 2 of 4: EOF\n`,
    `docker push ${ref} failed, try 3 of 4: EOF\n`,
    `docker push ${ref} failed, try 4 of 4: EOF\n`,
    'EOF',
  ]);

  expect(ctx.summary).toStrictEqual([]);
  expect(ctx.outputs).toStrictEqual([]);
});

test('it requires the output file', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['files'], { GITHUB_OUTPUT: '' });

  expect(exitCode).toBe(2);
  expect(ctx.errors).toStrictEqual(['publish-image: set GITHUB_OUTPUT, as the workflow sets it\n']);
  expect(ctx.stub.calls).toStrictEqual([]);
});

test('it refuses a commit that is not a full hash, before any docker call', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['files'], { GITHUB_SHA: '0123456' });

  expect(exitCode).toBe(1);
  expect(ctx.errors).toStrictEqual(['GITHUB_SHA must be a full commit hash: 0123456\n']);
  expect(ctx.stub.calls).toStrictEqual([]);
});

test('it requires the token', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['files'], { GH_TOKEN: '' });

  expect(exitCode).toBe(2);
  expect(ctx.errors).toStrictEqual(['publish-image: set GH_TOKEN, as the workflow sets it\n']);
  expect(ctx.stub.calls).toStrictEqual([]);
});

test('it refuses an image it does not know', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['nixie']);

  expect(exitCode).toBe(2);

  expect(ctx.errors).toStrictEqual([
    'usage: publish-image.ts <agent|files|boxxy|pepys|gateway|gateway-backup>\n',
  ]);
});

test('it refuses a pepys release pin that is not a version', async () => {
  const ctx = setupTest();

  ctx.setVersions('PEPYS_RELEASE=latest\n');

  const exitCode = await ctx.run(['pepys']);

  expect(exitCode).toBe(1);
  expect(ctx.errors).toStrictEqual(['PEPYS_RELEASE must be v<major>.<minor>.<patch>: latest\n']);
  expect(ctx.stub.calls).toStrictEqual([]);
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

  const exitCode = await ctx.run([kind]);

  expect(exitCode).toBe(0);
  expect(ctx.stub.calls[2]?.argv).toStrictEqual(['docker', 'tag', local, ref]);
  expect(ctx.outputs).toStrictEqual([`image=${ref}@${ctx.digest}\n`]);
});

test('it fails without a push when the kept image is missing', async () => {
  const ctx = setupTest();

  const stub = buildStubRunner((call) => {
    if (call.argv[1] === 'manifest') {
      return { exitCode: 1, stderr: 'manifest unknown' };
    }

    return call.argv[1] === 'tag'
      ? { exitCode: 1, stderr: 'No such image: cloud/atc-gateway-image\n' }
      : {};
  });

  const exitCode = await publishImage(
    {
      env: {
        GH_TOKEN: 'dummy-token',
        GITHUB_ACTOR: 'octocat',
        GITHUB_OUTPUT: 'output',
        GITHUB_SHA: ctx.commit,
        GITHUB_STEP_SUMMARY: 'summary',
      },
      run: stub.run,
      readText: () => Promise.resolve('GATEWAY_IMAGE_TAG=2.27.0\n'),
      appendText: () => Promise.resolve(),
      printErr: (text) => {
        ctx.errors.push(text);
      },
      wait: () => Promise.resolve(),
    },
    ['gateway'],
  );

  expect(exitCode).toBe(1);
  expect(stub.calls.map((call) => call.argv[1])).toStrictEqual(['login', 'manifest', 'tag']);
  expect(ctx.errors).toStrictEqual(['No such image: cloud/atc-gateway-image\n']);
});
