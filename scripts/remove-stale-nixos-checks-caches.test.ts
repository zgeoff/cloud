import { expect, mock, test } from 'bun:test';
import { removeStaleNixosChecksCaches } from './remove-stale-nixos-checks-caches.ts';
import type { Runner } from './run-process.ts';
import { buildStubCacheGH } from './src/test-utils/build-stub-cache-gh.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

function setupTest() {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return {
    printOut,
    printErr,
    remove: (run: Runner, args: readonly string[]) =>
      removeStaleNixosChecksCaches({ run, args, printOut, printErr }),

    // the call that lists the caches
    list: [
      'gh',
      'cache',
      'list',
      '--key',
      'nixos-checks-store-main-',
      '--ref',
      'refs/heads/main',
      '--limit',
      '100',
      '--json',
      'id,key',
      '--jq',
      String.raw`.[] | "\(.id) \(.key)"`,
    ],
  };
}

test('it deletes every cache an earlier run saved', async () => {
  const ctx = setupTest();

  const runner = buildStubRunner(
    buildStubCacheGH({
      list: {
        stdout:
          '31 nixos-checks-store-main-903\n17 nixos-checks-store-main-901\n12 nixos-checks-store-main-899\n',
      },
      deletes: { '17': {}, '12': {} },
    }),
  );

  const exitCode = await ctx.remove(runner.run, ['nixos-checks-store-main-903']);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(runner.calls.map((call) => call.argv)).toStrictEqual([
    ctx.list,
    ['gh', 'cache', 'delete', '17'],
    ['gh', 'cache', 'delete', '12'],
  ]);
});

test('it deletes nothing when the kept cache is alone', async () => {
  const ctx = setupTest();

  const runner = buildStubRunner(
    buildStubCacheGH({ list: { stdout: '31 nixos-checks-store-main-903\n' }, deletes: {} }),
  );

  const exitCode = await ctx.remove(runner.run, ['nixos-checks-store-main-903']);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(runner.calls.map((call) => call.argv)).toStrictEqual([ctx.list]);
});

test('it keeps a cache that a later run saved', async () => {
  const ctx = setupTest();

  const runner = buildStubRunner(
    buildStubCacheGH({
      list: {
        stdout:
          '40 nixos-checks-store-main-907\n31 nixos-checks-store-main-903\n17 nixos-checks-store-main-901\n',
      },
      deletes: { '17': {} },
    }),
  );

  const exitCode = await ctx.remove(runner.run, ['nixos-checks-store-main-903']);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(runner.calls.map((call) => call.argv)).toStrictEqual([
    ctx.list,
    ['gh', 'cache', 'delete', '17'],
  ]);
});

test('it names a cache it could not delete and goes on', async () => {
  const ctx = setupTest();

  const runner = buildStubRunner(
    buildStubCacheGH({
      list: {
        stdout:
          '31 nixos-checks-store-main-903\n17 nixos-checks-store-main-901\n12 nixos-checks-store-main-899\n',
      },
      deletes: { '17': { stderr: 'HTTP 404: Not Found\n', exitCode: 1 }, '12': {} },
    }),
  );

  const exitCode = await ctx.remove(runner.run, ['nixos-checks-store-main-903']);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'HTTP 404: Not Found\nremove-stale-nixos-checks-caches: left nixos-checks-store-main-901\n',
  });

  expect(runner.calls.map((call) => call.argv)).toStrictEqual([
    ctx.list,
    ['gh', 'cache', 'delete', '17'],
    ['gh', 'cache', 'delete', '12'],
  ]);
});

test('it fails with the gh error when the list fails', async () => {
  const ctx = setupTest();

  const runner = buildStubRunner(
    buildStubCacheGH({
      list: { stderr: 'HTTP 503: Service Unavailable\n', exitCode: 1 },
      deletes: {},
    }),
  );

  const exitCode = await ctx.remove(runner.run, ['nixos-checks-store-main-903']);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'HTTP 503: Service Unavailable\n',
  });

  expect(runner.calls.map((call) => call.argv)).toStrictEqual([ctx.list]);
});

test('it fails with its usage without a kept key', async () => {
  const ctx = setupTest();
  const runner = buildStubRunner();

  const exitCode = await ctx.remove(runner.run, []);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: remove-stale-nixos-checks-caches.ts <kept cache key>\n',
  });

  expect(runner.calls).toStrictEqual([]);
});
