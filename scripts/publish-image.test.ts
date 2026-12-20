import { expect, test } from 'bun:test';
import { createFakeClock, runClockUntil } from '@zgeoff/testing/clock';
import { publishImage } from './publish-image.ts';
import type { StubAnswer, StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

function setupTest() {
  const queued = new Map<string, readonly StubAnswer[]>();
  const callCounts = new Map<string, number>();

  let versions = 'PEPYS_RELEASE=v0.4.0\nGATEWAY_IMAGE_TAG=2.27.0\nBACKUP_IMAGE_TAG=2.24.0-r2\n';
  const commit = '0123456789abcdef0123456789abcdef01234567';
  const digest = `sha256:${'1'.repeat(64)}`;
  const missing = { exitCode: 1, stderr: 'manifest unknown' };
  const summary: string[] = [];
  const outputs: string[] = [];
  const errors: string[] = [];
  const clock = createFakeClock();

  const takeQueued = (verb: string): StubAnswer | undefined => {
    const answers = queued.get(verb) ?? [];
    const count = (callCounts.get(verb) ?? 0) + 1;

    callCounts.set(verb, count);

    return answers[Math.min(count, answers.length) - 1];
  };

  const handleDocker: StubHandler = (call) => {
    const [, verb = ''] = call.argv;
    const answer = takeQueued(verb);

    if (answer !== undefined) {
      return answer;
    }

    if (verb === 'manifest') {
      return missing;
    }

    if (verb === 'buildx') {
      return { stdout: `${digest}\n` };
    }

    if (verb === 'inspect') {
      return { stdout: `${call.argv[4]?.split(':')[0] ?? ''}@${digest}\n` };
    }

    return {};
  };

  const stub = buildStubRunner(handleDocker);

  const run = async (args: readonly string[], env: Readonly<Record<string, string>> = {}) => {
    let settled = false;

    const exitCodeRun = (async () => {
      try {
        return await publishImage(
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
            clock,
          },
          args,
        );
      } finally {
        settled = true;
      }
    })();

    await runClockUntil(clock, () => settled, { maxMs: 1_000_000 });

    return exitCodeRun;
  };

  return {
    stub,
    summary,
    outputs,
    errors,
    clock,
    run,
    commit,
    digest,
    blobHead:
      'failed to do request: Head "https://ghcr.io/v2/zgeoff/cloud-agent-image/blobs/sha256:378c40b5156a3221ae5f6f8ba5789305c9c2800e505dfc718400739176446ee3": EOF',
    setLogins: (...answers: readonly StubAnswer[]) => {
      queued.set('login', answers);
    },
    setLookups: (...answers: readonly StubAnswer[]) => {
      queued.set('manifest', answers);
    },
    setDigestReads: (...answers: readonly StubAnswer[]) => {
      queued.set('buildx', answers);
    },
    setPushes: (...answers: readonly StubAnswer[]) => {
      queued.set('push', answers);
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

  ctx.setLookups({ stdout: '{"digest":"sha256:3333"}' });

  const ref = `ghcr.io/zgeoff/cloud-agent-image:${ctx.commit}`;

  const exitCode = await ctx.run(['agent']);

  expect(exitCode).toBe(0);
  expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual(['login', 'manifest', 'buildx']);
  expect(ctx.summary).toStrictEqual([`${ref}: already published, not replaced\n`]);
  expect(ctx.outputs).toStrictEqual([`image=${ref}@${ctx.digest}\n`]);
});

test('it stops without a push on a lookup it cannot read', async () => {
  const ctx = setupTest();

  ctx.setLookups({
    exitCode: 1,
    stderr: 'unauthorized: authentication required',
  });

  const ref = `ghcr.io/zgeoff/cloud-boxxy:${ctx.commit}`;

  const exitCode = await ctx.run(['boxxy']);

  expect(exitCode).toBe(1);
  expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual(['login', 'manifest']);

  expect(ctx.errors).toStrictEqual([
    `cannot tell whether ${ref} exists: unauthorized: authentication required\n`,
  ]);

  expect(ctx.summary).toStrictEqual([]);
  expect(ctx.outputs).toStrictEqual([]);
});

test('it pushes again after a push that GHCR drops with EOF, and outputs the reference with the digest', async () => {
  const ctx = setupTest();

  ctx.setPushes({ exitCode: 1, stderr: `${ctx.blobHead}\n` }, {});

  const ref = `ghcr.io/zgeoff/cloud-agent-image:${ctx.commit}`;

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

  expect(ctx.clock.delays).toStrictEqual([10_000]);
  expect(ctx.outputs).toStrictEqual([`image=${ref}@${ctx.digest}\n`]);
  expect(ctx.summary).toStrictEqual([`${ref}: ghcr.io/zgeoff/cloud-agent-image@${ctx.digest}\n`]);

  expect(ctx.errors).toStrictEqual([
    `publish-image: docker push failed on its transport, try 1 of 4; trying again in 10 s: ${ctx.blobHead}\n`,
  ]);
});

test.each([
  ['a missing tag', { exitCode: 1, stderr: 'manifest unknown' }, ['tag', 'push', 'inspect']],
  ['a published tag', { stdout: '{"digest":"sha256:3333"}' }, ['buildx']],
])(
  'it looks up the tag again after a transport error, and goes on as %s says',
  async (_, answer, rest) => {
    const ctx = setupTest();

    ctx.setLookups(
      {
        exitCode: 1,
        stderr: 'Get "https://ghcr.io/v2/": net/http: TLS handshake timeout',
      },
      {
        exitCode: 1,
        stderr: 'read tcp 10.1.0.4:41234->140.82.112.34:443: read: connection reset by peer',
      },
      answer,
    );

    const exitCode = await ctx.run(['files']);

    expect(exitCode).toBe(0);

    expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual([
      'login',
      'manifest',
      'manifest',
      'manifest',
      ...rest,
    ]);

    expect(ctx.clock.delays).toStrictEqual([10_000, 30_000]);
  },
);

test('it never pushes when every lookup fails on its transport, and prints the last error', async () => {
  const ctx = setupTest();

  ctx.setLookups(
    { exitCode: 1, stderr: 'EOF' },
    { exitCode: 1, stderr: 'EOF' },
    { exitCode: 1, stderr: 'EOF' },
    { exitCode: 1, stderr: 'dial tcp: lookup ghcr.io: no such host' },
  );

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

  expect(ctx.clock.delays).toStrictEqual([10_000, 30_000, 60_000]);

  expect(ctx.errors.at(-1)).toBe(
    `cannot tell whether ${ref} exists: dial tcp: lookup ghcr.io: no such host\n`,
  );

  expect(ctx.outputs).toStrictEqual([]);
});

test('it fails with the last registry error when every push fails on its transport', async () => {
  const ctx = setupTest();

  ctx.setPushes(
    { exitCode: 1, stderr: 'received unexpected HTTP status: 503 Service Unavailable\n' },
    { exitCode: 1, stderr: `${ctx.blobHead}\n` },
    { exitCode: 1, stderr: `${ctx.blobHead}\n` },
    {
      exitCode: 1,
      stderr: 'read tcp 10.1.0.4:41234->140.82.112.34:443: connection reset by peer\n',
    },
  );

  const exitCode = await ctx.run(['pepys']);

  expect(exitCode).toBe(1);
  expect(ctx.stub.calls.filter((call) => call.argv[1] === 'push')).toHaveLength(4);
  expect(ctx.clock.delays).toStrictEqual([10_000, 30_000, 60_000]);

  expect(ctx.errors.at(-1)).toBe(
    'read tcp 10.1.0.4:41234->140.82.112.34:443: connection reset by peer\n',
  );

  expect(ctx.outputs).toStrictEqual([]);
});

test('it logs in again after a login that fails on its transport, with the token on stdin each time', async () => {
  const ctx = setupTest();

  ctx.setLogins(
    { exitCode: 1, stderr: 'Error response from daemon: Get "https://ghcr.io/v2/": EOF\n' },
    {},
  );

  const exitCode = await ctx.run(['files']);

  expect(exitCode).toBe(0);

  expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual([
    'login',
    'login',
    'manifest',
    'tag',
    'push',
    'inspect',
  ]);

  expect(ctx.stub.calls.slice(0, 2).map((call) => call.stdin)).toStrictEqual([
    'dummy-token',
    'dummy-token',
  ]);
});

test('it reads the digest of a published tag again after a read that fails on its transport', async () => {
  const ctx = setupTest();

  ctx.setLookups({ stdout: '{"digest":"sha256:3333"}' });

  ctx.setDigestReads(
    { exitCode: 1, stderr: 'ERROR: Get "https://ghcr.io/v2/": EOF\n' },
    { stdout: `${ctx.digest}\n` },
  );

  const ref = `ghcr.io/zgeoff/cloud-agent-image:${ctx.commit}`;

  const exitCode = await ctx.run(['agent']);

  expect(exitCode).toBe(0);

  expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual([
    'login',
    'manifest',
    'buildx',
    'buildx',
  ]);

  expect(ctx.outputs).toStrictEqual([`image=${ref}@${ctx.digest}\n`]);
});

test('it pushes a missing tag whose own name holds a transport word', async () => {
  const ctx = setupTest();

  ctx.setVersions('GATEWAY_IMAGE_TAG=2.27.0-EOF\n');

  ctx.setLookups({
    exitCode: 1,
    stderr: 'no such manifest: ghcr.io/zgeoff/atc-gateway:2.27.0-EOF\n',
  });

  const exitCode = await ctx.run(['gateway']);

  expect(exitCode).toBe(0);

  expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual([
    'login',
    'manifest',
    'tag',
    'push',
    'inspect',
  ]);

  expect(ctx.clock.delays).toStrictEqual([]);
});

test.each([
  'Put "https://ghcr.io/v2/zgeoff/cloud-pepys/blobs/uploads/": http2: client connection lost',
  'Put "https://ghcr.io/v2/zgeoff/cloud-pepys/manifests/unauthorized": http2: server sent GOAWAY',
  'Get "https://ghcr.io/v2/": read tcp 10.1.0.4:41234->140.82.112.34:443: i/o timeout',
])('it pushes again after %s', async (stderr) => {
  const ctx = setupTest();

  ctx.setPushes({ exitCode: 1, stderr: `${stderr}\n` }, {});

  const exitCode = await ctx.run(['pepys']);

  expect(exitCode).toBe(0);
  expect(ctx.stub.calls.filter((call) => call.argv[1] === 'push')).toHaveLength(2);
});

test.each([
  ['Get "https://ghcr.io/v2/": EOF'],
  ['EOF'],
  ['unauthorized: authentication required\nGet "https://ghcr.io/v2/": EOF'],
])('it never pushes when a lookup reports a missing manifest beside %s', async (stderr) => {
  const ctx = setupTest();

  ctx.setLookups({ exitCode: 1, stdout: 'manifest unknown', stderr });

  const exitCode = await ctx.run(['files']);

  expect(exitCode).toBe(1);
  expect(ctx.stub.calls.map((call) => call.argv[1])).not.toContain('tag');
  expect(ctx.stub.calls.map((call) => call.argv[1])).not.toContain('push');
  expect(ctx.outputs).toStrictEqual([]);
});

test('it prints the last registry error when docker writes it to stdout', async () => {
  const ctx = setupTest();

  ctx.setPushes({ exitCode: 1, stdout: 'registry read: EOF\n' });

  const exitCode = await ctx.run(['boxxy']);

  expect(exitCode).toBe(1);
  expect(ctx.errors.at(-1)).toBe('registry read: EOF\n');
});

test.each([
  'denied: permission_denied: write_package',
  'unauthorized: authentication required',
  'denied: permission denied for tag EOF',
])('it fails a push refused with %s without trying again', async (stderr) => {
  const ctx = setupTest();

  ctx.setPushes({ exitCode: 1, stderr: `${stderr}\n` }, {});

  const exitCode = await ctx.run(['gateway']);

  expect(exitCode).toBe(1);
  expect(ctx.stub.calls.filter((call) => call.argv[1] === 'push')).toHaveLength(1);
  expect(ctx.clock.delays).toStrictEqual([]);
  expect(ctx.errors).toStrictEqual([`${stderr}\n`]);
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
      clock: ctx.clock,
    },
    ['gateway'],
  );

  expect(exitCode).toBe(1);
  expect(stub.calls.map((call) => call.argv[1])).toStrictEqual(['login', 'manifest', 'tag']);
  expect(ctx.errors).toStrictEqual(['No such image: cloud/atc-gateway-image\n']);
});
