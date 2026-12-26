import { expect, mock, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildRealProgramHandler } from '../src/test-utils/build-real-program-handler.ts';
import { buildStubReleaseGH } from '../src/test-utils/build-stub-release-gh.ts';
import { buildStubRunner } from '../src/test-utils/build-stub-runner.ts';
import { createCloudCheckout } from '../src/test-utils/create-cloud-checkout.ts';
import { runReleaseBumps } from './run-release-bumps.ts';

function setupTest() {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return { printOut, printErr };
}

test('it runs each bump in its own group from a clean tree', async () => {
  const ctx = setupTest();

  const checkout = await createCloudCheckout({
    'scripts/release/release-pins.json': `${JSON.stringify(
      {
        'atc-agent': { version: '4.3.0', sum: '4'.repeat(64) },
        'atc-daemon': { version: '4.3.0', sum: '4'.repeat(64) },
        'atc-gateway': { version: '4.3.0', sum: '5'.repeat(64), tag: '4.3.0' },
      },
      null,
      2,
    )}\n`,
    'images/agent/Dockerfile': `ARG ATC_VERSION=4.3.0\nARG ATC_SHA256=${'4'.repeat(64)}\n`,
    'nixos/packages/atc.nix': `  version = "4.3.0";\n  sha256 = "${'4'.repeat(64)}";\n`,
    'images/atc-gateway/versions.env': `ATC_RELEASE=@zgeoff/atc@4.3.0\nATC_ASSET=atc-gateway-linux-x64\nATC_ASSET_SHA256=${'5'.repeat(64)}\nGATEWAY_IMAGE_TAG=4.3.0\n`,
  });

  await Promise.all([
    writeFile(join(checkout.clone, 'images/agent/Dockerfile'), 'ARG ATC_VERSION=9.9.9\n'),
    writeFile(join(checkout.clone, 'left-behind.txt'), 'a file a failed pin left\n'),
  ]);

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [
          {
            tag: '@zgeoff/atc@4.3.0',
            assets: {
              SHA256SUMS: `${'4'.repeat(64)}  atc-linux-x64\n${'5'.repeat(64)}  atc-gateway-linux-x64\n`,
            },
          },
        ],
      },
    }),
    buildRealProgramHandler(['git'], checkout.env),
  );

  const status = await runReleaseBumps({
    cwd: checkout.clone,
    env: {
      ...checkout.env,
      BUMPS: 'atc 4.3.0 4.3.0 4.2.0 4.3.0\natc 4.3.0 4.3.0 4.2.0 4.3.0\n',
    },
    run: stub.run,
    ...ctx,
  });

  const tree = await checkout.git(['-C', checkout.clone, 'status', '--porcelain']);

  expect(status).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    ['::group::atc 4.3.0\n'],
    [
      'atc-agent already pins 4.3.0\natc-daemon already pins 4.3.0\natc-gateway already pins 4.3.0\n',
    ],
    ['::endgroup::\n'],
    ['::group::atc 4.3.0\n'],
    [
      'atc-agent already pins 4.3.0\natc-daemon already pins 4.3.0\natc-gateway already pins 4.3.0\n',
    ],
    ['::endgroup::\n'],
  ]);

  expect(ctx.printErr.mock.calls).toStrictEqual([]);
  expect(tree).toBe('');
});

test('it runs every bump after a failed one then fails naming it', async () => {
  const ctx = setupTest();

  const checkout = await createCloudCheckout({
    'tracked.txt': 'unchanged',
  });

  const stub = buildStubRunner(
    buildStubReleaseGH({
      releases: {
        'zgeoff/atc': [{ tag: '@zgeoff/atc@4.3.0' }],
      },
    }),
    buildRealProgramHandler(['git'], checkout.env),
  );

  const status = await runReleaseBumps({
    cwd: checkout.clone,
    env: {
      ...checkout.env,
      BUMPS: 'atc 4.3.0 4.3.0 4.2.0 4.3.0\nnixie 0.7.0 0.6.2\n',
    },
    run: stub.run,
    ...ctx,
  });

  expect(status).toBe(1);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    ['::group::atc 4.3.0\n'],
    ['::error::the atc bump failed\n'],
    ['::endgroup::\n'],
    ['::group::nixie 0.7.0\n'],
    ['::error::the nixie bump failed\n'],
    ['::endgroup::\n'],
  ]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['release not found\n'],
    [
      'the latest 30 nixie releases do not reach the pinned v0.6.2, so the releases between go unread\n',
    ],
  ]);
});

test('it fails without bumps', async () => {
  const ctx = setupTest();
  const stub = buildStubRunner();

  const status = await runReleaseBumps({
    cwd: '/nonexistent/clone',
    env: {},
    run: stub.run,
    ...ctx,
  });

  expect(status).toBe(2);
  expect(ctx.printOut.mock.calls).toStrictEqual([]);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ["BUMPS must be set, as the check job's output sets it\n"],
  ]);

  expect(stub.calls).toStrictEqual([]);
});
