import { expect, test } from 'bun:test';
import { buildStubCacheGH } from './build-stub-cache-gh.ts';
import { buildStubRunner } from './build-stub-runner.ts';

test('it answers the list of store caches with the given answer', async () => {
  const stub = buildStubRunner(
    buildStubCacheGH({ list: { stdout: '31 nixos-checks-store-main-903\n' }, deletes: {} }),
  );

  const result = await stub.run([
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
  ]);

  expect(result.stdout.toString()).toBe('31 nixos-checks-store-main-903\n');
});

test('it answers a delete of a listed cache ID', async () => {
  const stub = buildStubRunner(
    buildStubCacheGH({ list: {}, deletes: { '17': { exitCode: 1, stderr: 'HTTP 404\n' } } }),
  );

  const result = await stub.run(['gh', 'cache', 'delete', '17']);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: Buffer.from(''),
    stderr: Buffer.from('HTTP 404\n'),
    timedOut: false,
  });
});

test('it fails closed for a delete of another cache', async () => {
  const stub = buildStubRunner(buildStubCacheGH({ list: {}, deletes: {} }));

  const result = await stub.run(['gh', 'cache', 'delete', '31']);

  expect(result.stderr.toString()).toBe('unexpected: ["gh","cache","delete","31"]\n');
});
