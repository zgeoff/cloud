import { expect, mock, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { holdProdLock } from './hold-prod-lock.ts';
import type { StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';
import { createStubLeaseHandler } from './src/test-utils/create-stub-lease-handler.ts';

async function setupTest(...handlers: readonly StubHandler[]) {
  const temp = createTempDir('hold-prod-lock-');
  const storeDirectory = join(temp.path, 'store');
  const sleep = mock<(durationMs: number) => Promise<void>>(() => Promise.resolve());

  await mkdir(join(storeDirectory, 'kube-system'), { recursive: true });

  const runner = buildStubStreamedRunner(
    ...handlers,
    createStubLeaseHandler(join(temp.path, 'bin'), storeDirectory),
  );

  return {
    storeDirectory,
    lease: join(storeDirectory, 'kube-system', 'cloud-prod-state.json'),
    sleep,
    calls: runner.calls,

    // runs the lock at a time, which a release and a usage error never read
    run: async (args: readonly string[], now = '', waitDelay = '0.1') => {
      const printErr = mock<(text: string) => void>();

      const exitCode = await holdProdLock({
        args,
        run: runner.run,
        clock: { now: () => Date.parse(now), sleep },
        waitDelay,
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

test('it takes the lock by creating the lease when there is none', async () => {
  const ctx = await setupTest();

  const result = await ctx.run(
    ['take', 'deploy-prod 4321', '6000', '3300'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr: 'hold-prod-lock: took the prod lock as deploy-prod 4321\n',
  });

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '1' },
    spec: {
      holderIdentity: 'deploy-prod 4321',
      leaseDurationSeconds: 6000,
      acquireTime: '2026-10-21T06:00:00.000000Z',
      renewTime: '2026-10-21T06:00:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.create]);
});

test('it takes a lease that no one holds by replacing it at its version', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: {
        namespace: 'kube-system',
        name: 'cloud-prod-state',
        resourceVersion: '8',
        uid: 'example-uid',
      },
      spec: {
        leaseDurationSeconds: 3000,
        acquireTime: '2026-10-20T05:41:00.000000Z',
        renewTime: '2026-10-20T05:41:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(
    ['take', 'drift-check 0a1b2c3d', '3000', '6300'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr: 'hold-prod-lock: took the prod lock as drift-check 0a1b2c3d\n',
  });

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: {
      namespace: 'kube-system',
      name: 'cloud-prod-state',
      resourceVersion: '9',
      uid: 'example-uid',
    },
    spec: {
      holderIdentity: 'drift-check 0a1b2c3d',
      leaseDurationSeconds: 3000,
      acquireTime: '2026-10-21T06:00:00.000000Z',
      renewTime: '2026-10-21T06:00:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.replace]);
});

test('it takes the lock again when it holds it already', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '3' },
      spec: {
        holderIdentity: 'deploy-prod 4322',
        leaseDurationSeconds: 6000,
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(
    ['take', 'deploy-prod 4322', '6000', '3300'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr: 'hold-prod-lock: took the prod lock as deploy-prod 4322\n',
  });

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '4' },
    spec: {
      holderIdentity: 'deploy-prod 4322',
      leaseDurationSeconds: 6000,
      acquireTime: '2026-10-21T06:00:00.000000Z',
      renewTime: '2026-10-21T06:00:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.replace]);
});

test('it takes over a lease whose holder let it run out', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '5' },
      spec: {
        holderIdentity: 'deploy-prod 4321',
        leaseDurationSeconds: 6000,
        acquireTime: '2026-01-01T00:00:00.000000Z',
        renewTime: '2026-01-01T00:00:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(
    ['take', 'drift-check 0a1b2c3d', '3000', '6300'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr:
      'hold-prod-lock: deploy-prod 4321 let the prod lock run out at 2026-01-01T01:40:00.000000Z; taking it over\nhold-prod-lock: took the prod lock as drift-check 0a1b2c3d\n',
  });

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '6' },
    spec: {
      holderIdentity: 'drift-check 0a1b2c3d',
      leaseDurationSeconds: 3000,
      acquireTime: '2026-10-21T06:00:00.000000Z',
      renewTime: '2026-10-21T06:00:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.replace]);
});

test('it makes a deploy prod run wait while a drift check holds the lock and take it once released', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: {
        holderIdentity: 'drift-check 0a1b2c3d',
        leaseDurationSeconds: 3000,
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  let released: unknown;

  // the holder releases the lock during the take's first pause
  ctx.sleep.mockImplementationOnce(async () => {
    released = await ctx.run(['release', 'drift-check 0a1b2c3d']);
  });

  const result = await ctx.run(
    ['take', 'deploy-prod 4321', '6000', '3300'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr:
      'hold-prod-lock: drift-check 0a1b2c3d holds the prod lock until 2099-01-01T00:50:00.000000Z; asking again in 0.1s\nhold-prod-lock: took the prod lock as deploy-prod 4321\n',
  });

  expect(released).toStrictEqual({
    exitCode: 0,
    stderr: 'hold-prod-lock: released the prod lock as drift-check 0a1b2c3d\n',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([[100]]);

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '4' },
    spec: {
      holderIdentity: 'deploy-prod 4321',
      leaseDurationSeconds: 6000,
      acquireTime: '2026-10-21T06:00:00.000000Z',
      renewTime: '2026-10-21T06:00:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([
    ctx.get,
    ctx.get,
    ctx.replace,
    ctx.get,
    ctx.replace,
  ]);
});

test('it makes a drift check wait while a deploy prod run holds the lock and take it once released', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: {
        holderIdentity: 'deploy-prod 4321',
        leaseDurationSeconds: 6000,
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  let released: unknown;

  // the holder releases the lock during the take's first pause
  ctx.sleep.mockImplementationOnce(async () => {
    released = await ctx.run(['release', 'deploy-prod 4321']);
  });

  const result = await ctx.run(
    ['take', 'drift-check 0a1b2c3d', '3000', '6300'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr:
      'hold-prod-lock: deploy-prod 4321 holds the prod lock until 2099-01-01T01:40:00.000000Z; asking again in 0.1s\nhold-prod-lock: took the prod lock as drift-check 0a1b2c3d\n',
  });

  expect(released).toStrictEqual({
    exitCode: 0,
    stderr: 'hold-prod-lock: released the prod lock as deploy-prod 4321\n',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([[100]]);

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '4' },
    spec: {
      holderIdentity: 'drift-check 0a1b2c3d',
      leaseDurationSeconds: 3000,
      acquireTime: '2026-10-21T06:00:00.000000Z',
      renewTime: '2026-10-21T06:00:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([
    ctx.get,
    ctx.get,
    ctx.replace,
    ctx.get,
    ctx.replace,
  ]);
});

test('it exits 75 when another holder still holds the lock after the wait', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: {
        holderIdentity: 'deploy-prod 4321',
        leaseDurationSeconds: 6000,
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(
    ['take', 'drift-check 0a1b2c3d', '3000', '0'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 75,
    stderr: 'hold-prod-lock: deploy-prod 4321 still holds the prod lock after 0s\n',
  });

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
    spec: {
      holderIdentity: 'deploy-prod 4321',
      leaseDurationSeconds: 6000,
      acquireTime: '2099-01-01T00:00:00.000000Z',
      renewTime: '2099-01-01T00:00:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it reads the lease again after another taker wins the race for it', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: { leaseDurationSeconds: 3000 },
    }),
  );

  await writeFile(
    join(ctx.storeDirectory, 'race.json'),
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state' },
      spec: {
        holderIdentity: 'deploy-prod 4321',
        leaseDurationSeconds: 6000,
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(
    ['take', 'drift-check 0a1b2c3d', '3000', '0'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 75,
    stderr: 'hold-prod-lock: deploy-prod 4321 still holds the prod lock after 0s\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.replace, ctx.get]);

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '3' },
    spec: {
      holderIdentity: 'deploy-prod 4321',
      leaseDurationSeconds: 6000,
      acquireTime: '2099-01-01T00:00:00.000000Z',
      renewTime: '2099-01-01T00:00:00.000000Z',
    },
  });
});

test('it exits 1 with kubectl s error when the api refuses the read', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.storeDirectory, 'forbidden'),
    'system:serviceaccount:example-ns:example-account\n',
  );

  const result = await ctx.run(
    ['take', 'drift-check 0a1b2c3d', '3000', '6300'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 1,
    stderr:
      'Error from server (Forbidden): leases.coordination.k8s.io "cloud-prod-state" is forbidden: User "system:serviceaccount:example-ns:example-account" cannot get resource "leases" in API group "coordination.k8s.io" in the namespace "kube-system"\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it releases the lock it holds by clearing the holder', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: {
        holderIdentity: 'deploy-prod 4321',
        leaseDurationSeconds: 6000,
        acquireTime: '2026-10-21T05:41:00.000000Z',
        renewTime: '2026-10-21T05:41:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(['release', 'deploy-prod 4321']);

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr: 'hold-prod-lock: released the prod lock as deploy-prod 4321\n',
  });

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '3' },
    spec: {
      leaseDurationSeconds: 6000,
      acquireTime: '2026-10-21T05:41:00.000000Z',
      renewTime: '2026-10-21T05:41:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.replace]);
});

test('it leaves a lock that another holder took over', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '4' },
      spec: {
        holderIdentity: 'drift-check 0a1b2c3d',
        leaseDurationSeconds: 3000,
        acquireTime: '2026-10-21T05:41:00.000000Z',
        renewTime: '2026-10-21T05:41:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(['release', 'deploy-prod 4321']);

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr: 'hold-prod-lock: deploy-prod 4321 does not hold the prod lock; leaving it\n',
  });

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '4' },
    spec: {
      holderIdentity: 'drift-check 0a1b2c3d',
      leaseDurationSeconds: 3000,
      acquireTime: '2026-10-21T05:41:00.000000Z',
      renewTime: '2026-10-21T05:41:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it leaves a lock that another holder took while it released it', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: {
        holderIdentity: 'deploy-prod 4321',
        leaseDurationSeconds: 6000,
        acquireTime: '2026-01-01T00:00:00.000000Z',
        renewTime: '2026-01-01T00:00:00.000000Z',
      },
    }),
  );

  await writeFile(
    join(ctx.storeDirectory, 'race.json'),
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state' },
      spec: {
        holderIdentity: 'drift-check 0a1b2c3d',
        leaseDurationSeconds: 3000,
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(['release', 'deploy-prod 4321']);

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr: 'hold-prod-lock: deploy-prod 4321 does not hold the prod lock; leaving it\n',
  });

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '3' },
    spec: {
      holderIdentity: 'drift-check 0a1b2c3d',
      leaseDurationSeconds: 3000,
      acquireTime: '2099-01-01T00:00:00.000000Z',
      renewTime: '2099-01-01T00:00:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.replace, ctx.get]);
});

test('it leaves nothing to release when there is no lease', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['release', 'deploy-prod 4321']);

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr: 'hold-prod-lock: deploy-prod 4321 does not hold the prod lock; leaving it\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it checks a lock that it holds and whose lease has not run out', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: {
        holderIdentity: 'deploy-prod 4321',
        leaseDurationSeconds: 6000,
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(['check', 'deploy-prod 4321'], '2026-10-21T06:00:00Z');

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr:
      'hold-prod-lock: deploy-prod 4321 holds the prod lock until 2099-01-01T01:40:00.000000Z\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it exits 3 on a check of a lock that another holder holds', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '4' },
      spec: {
        holderIdentity: 'drift-check 0a1b2c3d',
        leaseDurationSeconds: 3000,
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(['check', 'deploy-prod 4321'], '2026-10-21T06:00:00Z');

  expect(result).toStrictEqual({
    exitCode: 3,
    stderr:
      'hold-prod-lock: deploy-prod 4321 does not hold the prod lock; its holder is drift-check 0a1b2c3d\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it passes a check of a lock whose lease ran out while no one took it over', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: {
        holderIdentity: 'deploy-prod 4321',
        leaseDurationSeconds: 6000,
        acquireTime: '2026-01-01T00:00:00.000000Z',
        renewTime: '2026-01-01T00:00:00.000000Z',
      },
    }),
  );

  const result = await ctx.run(['check', 'deploy-prod 4321'], '2026-10-21T06:00:00Z');

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr:
      'hold-prod-lock: deploy-prod 4321 holds the prod lock; its lease ran out at 2026-01-01T01:40:00.000000Z, and no one took it over\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it exits 3 on a check when there is no lease', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['check', 'deploy-prod 4321'], '2026-10-21T06:00:00Z');

  expect(result).toStrictEqual({
    exitCode: 3,
    stderr: 'hold-prod-lock: deploy-prod 4321 does not hold the prod lock; its holder is no one\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it exits 1 with kubectl s error when the api refuses a check s read', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.storeDirectory, 'forbidden'),
    'system:serviceaccount:example-ns:example-account\n',
  );

  const result = await ctx.run(['check', 'deploy-prod 4321'], '2026-10-21T06:00:00Z');

  expect(result).toStrictEqual({
    exitCode: 1,
    stderr:
      'Error from server (Forbidden): leases.coordination.k8s.io "cloud-prod-state" is forbidden: User "system:serviceaccount:example-ns:example-account" cannot get resource "leases" in API group "coordination.k8s.io" in the namespace "kube-system"\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it rejects a take without a whole number of lease seconds with its usage', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['take', 'deploy-prod 4321', '10m', '3300']);

  expect(result).toStrictEqual({
    exitCode: 2,
    stderr:
      'usage: hold-prod-lock.ts take <holder> <lease seconds> <wait seconds> | release <holder> | check <holder>\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it rejects a release with an empty holder with its usage', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['release', '']);

  expect(result).toStrictEqual({
    exitCode: 2,
    stderr:
      'usage: hold-prod-lock.ts take <holder> <lease seconds> <wait seconds> | release <holder> | check <holder>\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it rejects a check without a holder with its usage', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['check']);

  expect(result).toStrictEqual({
    exitCode: 2,
    stderr:
      'usage: hold-prod-lock.ts take <holder> <lease seconds> <wait seconds> | release <holder> | check <holder>\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it exits 1 with kubectl s error when the api refuses the write', async () => {
  const ctx = await setupTest((call) =>
    call.argv[2] === 'create'
      ? {
          exitCode: 1,
          stderr:
            'Error from server (Forbidden): error when creating "STDIN": leases.coordination.k8s.io is forbidden: User "example-account" cannot create resource "leases" in API group "coordination.k8s.io" in the namespace "kube-system"\n',
        }
      : undefined,
  );

  const result = await ctx.run(
    ['take', 'deploy-prod 4321', '6000', '3300'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 1,
    stderr:
      'Error from server (Forbidden): error when creating "STDIN": leases.coordination.k8s.io is forbidden: User "example-account" cannot create resource "leases" in API group "coordination.k8s.io" in the namespace "kube-system"\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.create]);
});

test('it takes over a lease that has no renewal time', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: { holderIdentity: 'deploy-prod 4321', leaseDurationSeconds: 6000 },
    }),
  );

  const result = await ctx.run(
    ['take', 'drift-check 0a1b2c3d', '3000', '6300'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr:
      'hold-prod-lock: deploy-prod 4321 let the prod lock run out at 1970-01-01T01:40:00.000000Z; taking it over\nhold-prod-lock: took the prod lock as drift-check 0a1b2c3d\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.replace]);
});

test('it takes over no lease that has no duration', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: { holderIdentity: 'deploy-prod 4321', renewTime: '2026-10-20T06:00:00.000000Z' },
    }),
  );

  const result = await ctx.run(
    ['take', 'drift-check 0a1b2c3d', '3000', '6300'],
    '2026-10-21T06:00:00Z',
  );

  expect(result).toStrictEqual({
    exitCode: 1,
    stderr: 'hold-prod-lock: the lease of deploy-prod 4321 does not say when it runs out\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it asks again after 30 seconds by default', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: {
        holderIdentity: 'deploy-prod 4321',
        leaseDurationSeconds: 6000,
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  // the lease ends during the pause, as a holder's release leaves it
  ctx.sleep.mockImplementationOnce(async () => {
    await ctx.run(['release', 'deploy-prod 4321']);
  });

  const result = await ctx.run(
    ['take', 'drift-check 0a1b2c3d', '3000', '6300'],
    '2026-10-21T06:00:00Z',
    '',
  );

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr:
      'hold-prod-lock: deploy-prod 4321 holds the prod lock until 2099-01-01T01:40:00.000000Z; asking again in 30s\nhold-prod-lock: took the prod lock as drift-check 0a1b2c3d\n',
  });

  expect(ctx.sleep.mock.calls).toStrictEqual([[30_000]]);
});
