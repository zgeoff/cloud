import { expect, mock, test } from 'bun:test';
import { lstatSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { holdHostProdLock } from './hold-host-prod-lock.ts';
import { runProcess } from './run-process.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';
import { createDriftCheckTree } from './src/test-utils/create-drift-check-tree.ts';
import { createStubLeaseHandler } from './src/test-utils/create-stub-lease-handler.ts';
import { isLeaseTimeWithin } from './src/test-utils/is-lease-time-within.ts';

async function setupTest() {
  const temp = createTempDir('hold-host-prod-lock-');
  const stubDirectory = join(temp.path, 'bin');
  const storeDirectory = join(temp.path, 'store');
  const lockStatusFile = join(temp.path, 'lock-status');

  await mkdir(join(storeDirectory, 'kube-system'), { recursive: true });

  const runner = buildStubStreamedRunner(createStubLeaseHandler(stubDirectory, storeDirectory));

  return {
    tempDirectory: temp.path,
    stubDirectory,
    storeDirectory,
    lockStatusFile,
    lease: join(storeDirectory, 'kube-system', 'cloud-prod-state.json'),
    calls: runner.calls,

    // runs the hold at a time, which a release and a usage error never read
    run: async (
      args: readonly string[],
      given: Readonly<{ now?: string; lockStatusFile?: string }> = {},
    ) => {
      const printErr = mock<(text: string) => void>();

      const exitCode = await holdHostProdLock({
        args,
        run: runner.run,
        clock: { now: () => Date.parse(given.now ?? ''), sleep: () => Promise.resolve() },
        invocationID: '0a1b2c3d4e5f60718293a4b5c6d7e8f9',
        lockStatusFile: given.lockStatusFile ?? lockStatusFile,
        waitDelay: '',
        printErr,
      });

      return { exitCode, stderr: printErr.mock.calls.flat().join('') };
    },

    // the calls the script makes
    get: [
      'kubectl',
      '--request-timeout=30s',
      '--namespace',
      'kube-system',
      'get',
      'lease',
      'cloud-prod-state',
      '--output',
      'json',
    ],
    create: ['kubectl', '--request-timeout=30s', 'create', '--filename', '-'],
    replace: ['kubectl', '--request-timeout=30s', 'replace', '--filename', '-'],
  };
}

test('it takes the lock as the invocation for 3000 seconds and writes status 0', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['take'], { now: '2026-10-21T06:00:00Z' });

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr: 'hold-prod-lock: took the prod lock as drift-check 0a1b2c3d4e5f60718293a4b5c6d7e8f9\n',
  });

  const status = await readFile(ctx.lockStatusFile, 'utf8');

  expect(status).toBe('0\n');

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '1' },
    spec: {
      holderIdentity: 'drift-check 0a1b2c3d4e5f60718293a4b5c6d7e8f9',
      leaseDurationSeconds: 3000,
      acquireTime: '2026-10-21T06:00:00.000000Z',
      renewTime: '2026-10-21T06:00:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.create]);
});

test('it writes the take s status and exits 0 when the take fails', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.storeDirectory, 'forbidden'),
    'system:serviceaccount:example-ns:example-account\n',
  );

  const result = await ctx.run(['take'], { now: '2026-10-21T06:00:00Z' });

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr:
      'Error from server (Forbidden): leases.coordination.k8s.io "cloud-prod-state" is forbidden: User "system:serviceaccount:example-ns:example-account" cannot get resource "leases" in API group "coordination.k8s.io" in the namespace "kube-system"\n',
  });

  const status = await readFile(ctx.lockStatusFile, 'utf8');

  expect(status).toBe('1\n');
  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it releases the invocation s lock', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: {
        holderIdentity: 'drift-check 0a1b2c3d4e5f60718293a4b5c6d7e8f9',
        leaseDurationSeconds: 3000,
        acquireTime: '2026-10-21T05:41:00.000000Z',
        renewTime: '2026-10-21T05:41:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(['release']);

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr:
      'hold-prod-lock: released the prod lock as drift-check 0a1b2c3d4e5f60718293a4b5c6d7e8f9\n',
  });

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '3' },
    spec: {
      leaseDurationSeconds: 3000,
      acquireTime: '2026-10-21T05:41:00.000000Z',
      renewTime: '2026-10-21T05:41:00.000000Z',
    },
  });

  expect(lstatSync(ctx.lockStatusFile, { throwIfNoEntry: false })).toBeUndefined();
  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.replace]);
});

test('it refuses to run without its status file', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['take'], { lockStatusFile: '' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stderr: 'hold-host-prod-lock: set LOCK_STATUS_FILE\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it rejects an unknown argument with its usage', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['renew']);

  expect(result).toStrictEqual({
    exitCode: 2,
    stderr: 'usage: hold-host-prod-lock.ts take|release\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it runs as a program from the host s tree without node_modules', async () => {
  const ctx = await setupTest();

  const scripts = createDriftCheckTree(join(ctx.tempDirectory, 'tree'));
  const startMs = Date.now();

  const result = await runProcess(
    [process.execPath, '--no-install', join(scripts, 'hold-host-prod-lock.ts'), 'take'],
    {
      cwd: ctx.tempDirectory,
      env: {
        PATH: ctx.stubDirectory,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
        INVOCATION_ID: '0a1b2c3d4e5f60718293a4b5c6d7e8f9',
        LOCK_STATUS_FILE: ctx.lockStatusFile,
      },
    },
  );

  expect({
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: 'hold-prod-lock: took the prod lock as drift-check 0a1b2c3d4e5f60718293a4b5c6d7e8f9\n',
  });

  const status = await readFile(ctx.lockStatusFile, 'utf8');

  expect(status).toBe('0\n');

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ctx.create]);

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '1' },
    spec: {
      holderIdentity: 'drift-check 0a1b2c3d4e5f60718293a4b5c6d7e8f9',
      leaseDurationSeconds: 3000,
      acquireTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
      renewTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
    },
  });
});
