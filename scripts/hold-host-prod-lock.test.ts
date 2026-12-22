import { expect, test } from 'bun:test';
import { lstatSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLeaseKubectl } from './src/test-utils/create-stub-lease-kubectl.ts';
import { isLeaseTimeWithin } from './src/test-utils/is-lease-time-within.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('hold-host-prod-lock-');
  const stubDirectory = join(temp.path, 'bin');
  const storeDirectory = join(temp.path, 'store');

  await mkdir(join(storeDirectory, 'kube-system'), { recursive: true });

  createStubLeaseKubectl(stubDirectory, { storeDirectory });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'hold-host-prod-lock.sh'),
    commands: ['bash', 'dirname', 'jq', 'date', 'mktemp', 'rm', 'grep', 'cat'],
    env: {
      INVOCATION_ID: '0a1b2c3d4e5f60718293a4b5c6d7e8f9',
      LOCK_STATUS_FILE: join(temp.path, 'lock-status'),
      KUBECONFIG: join(temp.path, 'kubeconfig'),
    },
    storeDirectory,
    lease: join(storeDirectory, 'kube-system', 'cloud-prod-state.json'),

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

  const startMs = Date.now();

  const result = await runBashScript({ ...ctx, args: ['take'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: 'hold-prod-lock: took the prod lock as drift-check 0a1b2c3d4e5f60718293a4b5c6d7e8f9\n',
  });

  const status = await readFile(ctx.env.LOCK_STATUS_FILE, 'utf8');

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
      acquireTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
      renewTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
    },
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ctx.create]);
});

test('it writes the take s status and exits 0 when the take fails', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.storeDirectory, 'forbidden'),
    'system:serviceaccount:example-ns:example-account\n',
  );

  const result = await runBashScript({ ...ctx, args: ['take'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'Error from server (Forbidden): leases.coordination.k8s.io "cloud-prod-state" is forbidden: User "system:serviceaccount:example-ns:example-account" cannot get resource "leases" in API group "coordination.k8s.io" in the namespace "kube-system"\n',
  });

  const status = await readFile(ctx.env.LOCK_STATUS_FILE, 'utf8');

  expect(status).toBe('1\n');

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get]);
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

  const result = await runBashScript({ ...ctx, args: ['release'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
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

  expect(lstatSync(ctx.env.LOCK_STATUS_FILE, { throwIfNoEntry: false })).toBeUndefined();

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ctx.replace]);
});

test('it refuses to run without its status file', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    args: ['take'],
    env: { INVOCATION_ID: ctx.env.INVOCATION_ID, KUBECONFIG: ctx.env.KUBECONFIG },
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'hold-host-prod-lock: set LOCK_STATUS_FILE\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it rejects an unknown argument with its usage', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['renew'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: hold-host-prod-lock.sh take|release\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
