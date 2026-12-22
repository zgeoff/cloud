import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

// The gh answers follow `gh cache list --help`, `gh cache delete --help` (gh 2.102.0, 2026-10-28)
// and `gh help exit-codes` (2026-10-12): the list prints what --jq does, and a failure exits 1.
function setupTest() {
  const temp = createTempDir('remove-stale-nixos-checks-caches-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'remove-stale-nixos-checks-caches.sh'),
    commands: ['mktemp', 'rm'],
    env: {},

    // the call that lists the caches
    list: [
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

  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '31 nixos-checks-store-main-903\n17 nixos-checks-store-main-901\n12 nixos-checks-store-main-899\n',
      },
      { args: ['cache', 'delete', '17'] },
      { args: ['cache', 'delete', '12'] },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['nixos-checks-store-main-903'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['gh', ctx.list].flat(),
    ['gh', 'cache', 'delete', '17'],
    ['gh', 'cache', 'delete', '12'],
  ]);

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it deletes nothing when the kept cache is alone', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [{ args: ctx.list, stdout: '31 nixos-checks-store-main-903\n' }],
  });

  const result = await runBashScript({ ...ctx, args: ['nixos-checks-store-main-903'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['gh', ctx.list].flat()]);
});

test('it keeps a cache that a later run saved', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '40 nixos-checks-store-main-907\n31 nixos-checks-store-main-903\n17 nixos-checks-store-main-901\n',
      },
      { args: ['cache', 'delete', '17'] },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['nixos-checks-store-main-903'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['gh', ctx.list].flat(), ['gh', 'cache', 'delete', '17']]);
});

test('it names a cache it could not delete and goes on', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '31 nixos-checks-store-main-903\n17 nixos-checks-store-main-901\n12 nixos-checks-store-main-899\n',
      },
      { args: ['cache', 'delete', '17'], stderr: 'HTTP 404: Not Found\n', exitCode: 1 },
      { args: ['cache', 'delete', '12'] },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['nixos-checks-store-main-903'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'HTTP 404: Not Found\nremove-stale-nixos-checks-caches: left nixos-checks-store-main-901\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['gh', ctx.list].flat(),
    ['gh', 'cache', 'delete', '17'],
    ['gh', 'cache', 'delete', '12'],
  ]);
});

test('it fails with the gh error when the list fails', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [{ args: ctx.list, stderr: 'HTTP 503: Service Unavailable\n', exitCode: 1 }],
  });

  const result = await runBashScript({ ...ctx, args: ['nixos-checks-store-main-903'] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'HTTP 503: Service Unavailable\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['gh', ctx.list].flat()]);

  expect(readdirSync(join(ctx.tempDirectory, 'tmp'))).toStrictEqual([]);
});

test('it fails with its usage without a kept key', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'gh', { answers: [] });

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: remove-stale-nixos-checks-caches.sh <kept cache key>\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
