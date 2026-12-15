import { expect, mock, test } from 'bun:test';
import { buildRealProgramHandler } from '../src/test-utils/build-real-program-handler.ts';
import { buildStubRunner } from '../src/test-utils/build-stub-runner.ts';
import { createCloudCheckout } from '../src/test-utils/create-cloud-checkout.ts';
import { getReleaseRecord } from '../src/test-utils/get-release-record.ts';
import { collectPinValues } from './collect-pin-values.ts';
import { readBuiltValues } from './read-built-values.ts';

// A history of three commits on main: the first, whose images the stack pins, a second that writes
// the pins, and a third that changes the files named by `changed`.
async function setupTest(changed: Readonly<Record<string, string>>) {
  const checkout = await createCloudCheckout({
    'infra/Pulumi.prod.yaml': 'start\n',
    'packages/files/main.ts': 'one\n',
    'deploy/boxxy/server.ts': 'one\n',
    'images/pepys/Dockerfile': 'one\n',
    'README.md': 'one\n',
  });

  const git = (args: readonly string[]) => checkout.git(['-C', checkout.seed, ...args]);

  const first = await git(['rev-parse', 'HEAD']);

  await Bun.write(
    `${checkout.seed}/infra/Pulumi.prod.yaml`,
    [
      `    image: ghcr.io/zgeoff/cloud-files:${first}@sha256:${'1'.repeat(64)}`,
      `    image: ghcr.io/zgeoff/cloud-pepys:0.4.6-${first.slice(0, 12)}@sha256:${'2'.repeat(64)}`,
      `    image: ghcr.io/zgeoff/cloud-boxxy:${first}@sha256:${'3'.repeat(64)}`,
      '',
    ].join('\n'),
  );

  await git(['commit', '-qam', 'pin the images']);

  await Promise.all(
    Object.entries(changed).map(([path, text]) => Bun.write(`${checkout.seed}/${path}`, text)),
  );

  await git(['commit', '-qam', 'change an input', '--allow-empty']);

  const head = await git(['rev-parse', 'HEAD']);
  const older = await git(['rev-parse', 'HEAD~1']);

  await git(['push', '-q', 'origin', 'main']);

  await checkout.git(['-C', checkout.clone, 'pull', '-q', 'origin', 'main']);

  const record = getReleaseRecord('cloud-images');

  const holdAt = async (commit: string) => {
    const text = await Bun.file(`${checkout.clone}/infra/Pulumi.prod.yaml`).text();

    const files = { 'infra/Pulumi.prod.yaml': text.replaceAll(first, commit) };
    const held = collectPinValues(record, files);

    return held instanceof Error ? {} : held;
  };

  const stub = buildStubRunner(buildRealProgramHandler(['git'], checkout.env));

  return {
    first,
    head,
    read: async (
      sha: string,
      overrides: Readonly<Record<string, string>> = {},
      pinnedAt: string = first,
    ) => {
      const built = record.source.kind === 'published-images' ? record.source.images : [];

      return readBuiltValues(
        {
          cwd: checkout.clone,
          env: {
            ...checkout.env,
            GITHUB_SHA: sha,
            FILES_IMAGE: `ghcr.io/zgeoff/cloud-files:${head}@sha256:${'a'.repeat(64)}`,
            PEPYS_IMAGE: `ghcr.io/zgeoff/cloud-pepys:0.4.6-${head.slice(0, 12)}@sha256:${'b'.repeat(64)}`,
            BOXXY_IMAGE: `ghcr.io/zgeoff/cloud-boxxy:${head}@sha256:${'c'.repeat(64)}`,
            ...overrides,
          },
          run: stub.run,
          printOut: mock<(text: string) => void>(),
          printErr: mock<(text: string) => void>(),
        },
        {
          record,
          built: built.filter((image) => 'reference' in image),
          held: await holdAt(pinnedAt),
        },
      );
    },
    older,
  };
}

test('it names the stored reference of the image whose inputs changed and keeps the other pins', async () => {
  const ctx = await setupTest({ 'packages/files/main.ts': 'two\n' });
  const read = await ctx.read(ctx.head);

  expect(read).toStrictEqual({
    version: ctx.head.slice(0, 12),
    values: {
      tags: {
        'cloud-files': ctx.head,
        'cloud-pepys': `0.4.6-${ctx.first.slice(0, 12)}`,
        'cloud-boxxy': ctx.first,
      },
      digests: {
        'cloud-files': `sha256:${'a'.repeat(64)}`,
        'cloud-pepys': `sha256:${'2'.repeat(64)}`,
        'cloud-boxxy': `sha256:${'3'.repeat(64)}`,
      },
    },
    source: {
      text: ctx.head.slice(0, 12),
      url: `https://github.com/zgeoff/cloud/commit/${ctx.head}`,
    },
  });
});

test('it skips when no image input changed since its pin', async () => {
  const ctx = await setupTest({ 'README.md': 'two\n' });
  const read = await ctx.read(ctx.head);

  expect(read).toStrictEqual({
    skip: `no image of ${ctx.head.slice(0, 12)} has new inputs, so no pin moves`,
  });
});

test('it skips when the run is of a commit that the pins already follow', async () => {
  const ctx = await setupTest({ 'packages/files/main.ts': 'two\n' });

  // the pins name the newest commit, so the older commit's run must leave them
  const read = await ctx.read(ctx.older, {}, ctx.head);

  expect(read).toStrictEqual({
    skip: `no image of ${ctx.older.slice(0, 12)} has new inputs, so no pin moves`,
  });
});

test('it fails when the run stored no reference for an image whose inputs changed', async () => {
  const ctx = await setupTest({ 'packages/files/main.ts': 'two\n' });
  const read = await ctx.read(ctx.head, { FILES_IMAGE: '' });

  expect(read).toStrictEqual(new Error("the run stored no cloud-files reference: ''"));
});

test('it fails when the run is of no full commit hash', async () => {
  const ctx = await setupTest({});
  const read = await ctx.read('abc');

  expect(read).toStrictEqual(new Error('GITHUB_SHA must be a full commit hash: abc'));
});
