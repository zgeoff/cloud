import { expect, test } from 'bun:test';
import { publishImage } from './publish-image.ts';
import type { StubAnswer, StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

function setupTest() {
  let lookup: StubAnswer | undefined;
  let versions = 'PEPYS_RELEASE=v0.4.0\n';
  const commit = '0123456789abcdef0123456789abcdef01234567';
  const digest = `sha256:${'1'.repeat(64)}`;
  const missing = { exitCode: 1, stderr: 'manifest unknown' };
  const summary: string[] = [];
  const errors: string[] = [];

  const answers: StubHandler = (call) => {
    const [, verb] = call.argv;

    if (verb === 'manifest') {
      return lookup ?? missing;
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
          GITHUB_SHA: commit,
          GITHUB_STEP_SUMMARY: 'summary',
          ...env,
        },
        run: stub.run,
        readText: () => Promise.resolve(versions),
        appendText: (_path, text) => {
          summary.push(text);

          return Promise.resolve();
        },
        printErr: (text) => {
          errors.push(text);
        },
      },
      args,
    );

  return {
    stub,
    summary,
    errors,
    run,
    commit,
    digest,
    setLookup: (answer: StubAnswer) => {
      lookup = answer;
    },
    setVersions: (text: string) => {
      versions = text;
    },
  };
}

test('it tags the kept image with the commit, pushes it and records its digest', async () => {
  const ctx = setupTest();
  const ref = `ghcr.io/zgeoff/cloud-files:${ctx.commit}`;

  const exitCode = await ctx.run(['files']);

  expect(exitCode).toBe(0);

  expect(ctx.stub.calls.map((call) => call.argv)).toStrictEqual([
    ['docker', 'login', 'ghcr.io', '-u', 'octocat', '--password-stdin'],
    ['docker', 'tag', 'cloud/files-image', ref],
    ['docker', 'manifest', 'inspect', ref],
    ['docker', 'push', ref],
    ['docker', 'inspect', '--format', '{{index .RepoDigests 0}}', ref],
  ]);

  expect(ctx.stub.calls[0]?.stdin).toBe('dummy-token');
  expect(ctx.summary).toStrictEqual([`${ref}: ghcr.io/zgeoff/cloud-files@${ctx.digest}\n`]);
  expect(ctx.errors).toStrictEqual([]);
});

test('it names the pepys tag by the pinned release and the first 12 digits of the commit', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(['pepys']);

  expect(exitCode).toBe(0);

  expect(ctx.stub.calls[1]?.argv).toStrictEqual([
    'docker',
    'tag',
    'cloud/pepys-image',
    'ghcr.io/zgeoff/cloud-pepys:0.4.0-0123456789ab',
  ]);
});

test('it skips a published tag and pushes nothing', async () => {
  const ctx = setupTest();

  ctx.setLookup({ stdout: '{"digest":"sha256:3333"}' });

  const ref = `ghcr.io/zgeoff/cloud-agent-image:${ctx.commit}`;

  const exitCode = await ctx.run(['agent']);

  expect(exitCode).toBe(0);
  expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual(['login', 'tag', 'manifest']);
  expect(ctx.summary).toStrictEqual([`${ref}: already published, not replaced\n`]);
});

test('it stops without a push on a lookup it cannot read', async () => {
  const ctx = setupTest();

  ctx.setLookup({ exitCode: 1, stderr: 'dial tcp: lookup ghcr.io: no such host' });

  const ref = `ghcr.io/zgeoff/cloud-boxxy:${ctx.commit}`;

  const exitCode = await ctx.run(['boxxy']);

  expect(exitCode).toBe(1);
  expect(ctx.stub.calls.map((call) => call.argv[1])).toStrictEqual(['login', 'tag', 'manifest']);

  expect(ctx.errors).toStrictEqual([
    `cannot tell whether ${ref} exists: dial tcp: lookup ghcr.io: no such host\n`,
  ]);

  expect(ctx.summary).toStrictEqual([]);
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
  expect(ctx.errors).toStrictEqual(['usage: publish-image.ts <agent|files|boxxy|pepys>\n']);
});

test('it refuses a pepys release pin that is not a version', async () => {
  const ctx = setupTest();

  ctx.setVersions('PEPYS_RELEASE=latest\n');

  const exitCode = await ctx.run(['pepys']);

  expect(exitCode).toBe(1);
  expect(ctx.errors).toStrictEqual(['PEPYS_RELEASE must be v<major>.<minor>.<patch>: latest\n']);
  expect(ctx.stub.calls).toStrictEqual([]);
});
