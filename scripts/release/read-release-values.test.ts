import { expect, test } from 'bun:test';
import { HttpResponse, http } from 'msw';
import { buildStubReleaseDocker } from '../src/test-utils/build-stub-release-docker.ts';
import { buildStubReleaseGH } from '../src/test-utils/build-stub-release-gh.ts';
import { buildStubRunner } from '../src/test-utils/build-stub-runner.ts';
import { getReleaseRecord } from '../src/test-utils/get-release-record.ts';
import { network } from '../src/test-utils/network.ts';
import { readReleaseValues } from './read-release-values.ts';

test.each([
  { message: 'no assets match the file pattern', lastTag: 'v0.185.2', error: 'release not found' },
  { message: 'HTTP 503', lastTag: 'v0.185.1', error: 'HTTP 503' },
])('it reports the download failure at $lastTag after $message', async (scenario) => {
  const stub = buildStubRunner(
    (call) =>
      call.argv[2] === 'download' && call.argv[3] === 'v0.185.1'
        ? { exitCode: 1, stderr: scenario.message }
        : undefined,
    buildStubReleaseGH({
      releases: {
        'zgeoff/nixie': [{ tag: 'v0.185.2' }, { tag: 'v0.185.1' }, { tag: 'v0.185.0' }],
      },
    }),
  );

  const read = await readReleaseValues({
    record: getReleaseRecord('nixie'),
    version: '0.185.2',
    pinned: ['0.185.0'],
    run: stub.run,
  });

  expect(read).toStrictEqual(new Error(scenario.error));
  expect(stub.calls.at(-1)?.argv).toContain(scenario.lastTag);
});

test('it reads an atc release SHA256SUMS for a sums source', async () => {
  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [
          {
            tag: '@zgeoff/atc@4.3.0',
            assets: { SHA256SUMS: `${'a'.repeat(64)}  atc-linux-x64\n` },
          },
        ],
      },
    }),
  );

  const read = await readReleaseValues({
    record: getReleaseRecord('atc'),
    version: '4.3.0',
    pinned: ['4.2.0', '4.2.0', '4.2.0'],
    run: stub.run,
  });

  expect(read).toStrictEqual({
    values: { sha256sums: `${'a'.repeat(64)}  atc-linux-x64\n` },
    flags: [],
  });
});

test('it fails without values when the atc release lacks its sums', async () => {
  const stub = buildStubRunner(
    buildStubReleaseGH({ releases: { 'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0' }] } }),
  );

  const read = await readReleaseValues({
    record: getReleaseRecord('atc'),
    version: '4.3.0',
    pinned: ['4.2.0', '4.2.0', '4.2.0'],
    run: stub.run,
  });

  expect(read).toStrictEqual(new Error('release not found'));
});

test('it reads the imp commit, both image digests and the plugin asset sha256 for an image-digests source', async () => {
  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/impz': [
          {
            tag: 'v1.0.1',
            commit: 'c'.repeat(40),
            digests: {
              'pulumi-resource-impz-v1.0.1-linux-amd64.tar.gz': `sha256:${'5'.repeat(64)}`,
            },
          },
        ],
      },
    }),
    buildStubReleaseDocker({
      manifests: {
        'ghcr.io/zgeoff/imp-host:1.0.1': `sha256:${'3'.repeat(64)}`,
        'ghcr.io/zgeoff/imp-base:1.0.1': `sha256:${'4'.repeat(64)}`,
      },
    }).answer,
  );

  const read = await readReleaseValues({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    pinned: ['1.0.0', '1.0.0', '1.0.0'],
    run: stub.run,
  });

  expect(read).toStrictEqual({
    values: {
      commit: 'c'.repeat(40),
      digests: {
        'imp-host': `sha256:${'3'.repeat(64)}`,
        'imp-base': `sha256:${'4'.repeat(64)}`,
      },
      assetSums: { 'pulumi-resource-impz-v1.0.1-linux-amd64.tar.gz': '5'.repeat(64) },
    },
    flags: [],
  });
});

test('it fails an imp release whose plugin asset lists no digest', async () => {
  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/impz': [
          {
            tag: 'v1.0.1',
            commit: 'c'.repeat(40),
            digests: { 'pulumi-resource-impz-v1.0.1-linux-amd64.tar.gz': null },
          },
        ],
      },
    }),
    buildStubReleaseDocker({
      manifests: {
        'ghcr.io/zgeoff/imp-host:1.0.1': `sha256:${'3'.repeat(64)}`,
        'ghcr.io/zgeoff/imp-base:1.0.1': `sha256:${'4'.repeat(64)}`,
      },
    }).answer,
  );

  const read = await readReleaseValues({
    record: getReleaseRecord('imp'),
    version: '1.0.1',
    pinned: ['1.0.0', '1.0.0', '1.0.0'],
    run: stub.run,
  });

  expect(read).toStrictEqual(
    new Error(
      'the release lists no sha256 digest for pulumi-resource-impz-v1.0.1-linux-amd64.tar.gz',
    ),
  );
});

test('it reads the auto-mode package from the npm registry for an npm-tarball source', async () => {
  const stub = buildStubRunner();

  network.use(
    http.get(
      'https://registry.npmjs.org/auto-mode/2.1.0',
      () => new HttpResponse('Not Found', { status: 404 }),
    ),
  );

  const read = await readReleaseValues({
    record: getReleaseRecord('auto-mode'),
    version: '2.1.0',
    pinned: ['2.0.0'],
    run: stub.run,
  });

  expect(read).toStrictEqual(
    new Error('the npm registry answered 404 for https://registry.npmjs.org/auto-mode/2.1.0'),
  );
});

test('it reads each asset sum from the release digests for an asset-digests source', async () => {
  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'openai/codex': [
          {
            tag: 'rust-v0.172.0',
            digests: {
              'codex-package-x86_64-unknown-linux-musl.tar.gz': `sha256:${'a'.repeat(64)}`,
              'codex-package-source.zip': null,
              'codex-package-bad.zip': `sha512:${'b'.repeat(64)}`,
            },
          },
        ],
      },
    }),
  );

  const read = await readReleaseValues({
    record: getReleaseRecord('codex'),
    version: '0.172.0',
    pinned: ['0.160.1'],
    run: stub.run,
  });

  expect(read).toStrictEqual({
    values: { assetSums: { 'codex-package-x86_64-unknown-linux-musl.tar.gz': 'a'.repeat(64) } },
    flags: [],
  });
});

test('it fails without values when the release lists no digest for a pinned asset', async () => {
  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'openai/codex': [
          {
            tag: 'rust-v0.172.0',
            digests: { 'codex-package-x86_64-unknown-linux-musl.tar.gz': null },
          },
        ],
      },
    }),
  );

  const read = await readReleaseValues({
    record: getReleaseRecord('codex'),
    version: '0.172.0',
    pinned: ['0.160.1'],
    run: stub.run,
  });

  expect(read).toStrictEqual(
    new Error(
      'the release lists no sha256 digest for codex-package-x86_64-unknown-linux-musl.tar.gz',
    ),
  );
});

test('it fails without values when the asset-digests release is missing', async () => {
  const stub = buildStubRunner(buildStubReleaseGH({ releases: { 'openai/codex': [] } }));

  const read = await readReleaseValues({
    record: getReleaseRecord('codex'),
    version: '0.172.0',
    pinned: ['0.160.1'],
    run: stub.run,
  });

  expect(read).toStrictEqual(new Error('gh: Not Found (HTTP 404)'));
});
