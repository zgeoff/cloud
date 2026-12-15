import { expect, test } from 'bun:test';
import { HttpResponse, http } from 'msw';
import { buildStubReleaseDocker } from '../src/test-utils/build-stub-release-docker.ts';
import { buildStubReleaseGH } from '../src/test-utils/build-stub-release-gh.ts';
import { buildStubRunner } from '../src/test-utils/build-stub-runner.ts';
import { getReleaseRecord } from '../src/test-utils/get-release-record.ts';
import { network } from '../src/test-utils/network.ts';
import { readReleaseValues } from './read-release-values.ts';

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

test('it reads the nixie digests and flags from the notes for a release-notes source', async () => {
  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/nixie': [
          {
            tag: 'v0.32.0',
            notes: `## Migrations\n\n- 0009 adds an index\n\n## Images\n\n- \`ghcr.io/zgeoff/nixie@sha256:${'5'.repeat(64)}\`\n- \`ghcr.io/zgeoff/nixie-web@sha256:${'6'.repeat(64)}\`\n- \`ghcr.io/zgeoff/nixie-backup@sha256:${'7'.repeat(64)}\`\n`,
          },
          { tag: 'v0.31.0', notes: '## Images\n' },
        ],
      },
    }),
  );

  const read = await readReleaseValues({
    record: getReleaseRecord('nixie'),
    version: '0.32.0',
    pinned: ['0.31.0', '0.31.0'],
    run: stub.run,
  });

  expect(read).toStrictEqual({
    values: {
      digests: {
        nixie: `sha256:${'5'.repeat(64)}`,
        'nixie-web': `sha256:${'6'.repeat(64)}`,
        'nixie-backup': `sha256:${'7'.repeat(64)}`,
      },
    },
    flags: ['migrations'],
  });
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
