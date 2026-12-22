import { expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLeaseKubectl } from './src/test-utils/create-stub-lease-kubectl.ts';
import { isLeaseTimeWithin } from './src/test-utils/is-lease-time-within.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';
import { toShellArg } from './to-shell-arg.ts';

async function setupTest() {
  const temp = createTempDir('hold-prod-lock-');
  const stubDirectory = join(temp.path, 'bin');
  const storeDirectory = join(temp.path, 'store');

  await mkdir(join(storeDirectory, 'kube-system'), { recursive: true });

  createStubLeaseKubectl(stubDirectory, { storeDirectory });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'hold-prod-lock.sh'),
    commands: ['bash', 'jq', 'date', 'mktemp', 'rm', 'grep', 'cat'],
    env: { KUBECONFIG: join(temp.path, 'kubeconfig') },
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

test('it takes the lock by creating the lease when there is none', async () => {
  const ctx = await setupTest();

  const startMs = Date.now();

  const result = await runBashScript({
    ...ctx,
    args: ['take', 'deploy-prod 4321', '6000', '3300'],
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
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
      acquireTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
      renewTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
    },
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ctx.create]);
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

  const startMs = Date.now();

  const result = await runBashScript({
    ...ctx,
    args: ['take', 'drift-check 0a1b2c3d', '3000', '6300'],
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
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
      acquireTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
      renewTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
    },
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ctx.replace]);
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

  const startMs = Date.now();

  const result = await runBashScript({
    ...ctx,
    args: ['take', 'deploy-prod 4322', '6000', '3300'],
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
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
      acquireTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
      renewTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
    },
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ctx.replace]);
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

  const startMs = Date.now();

  const result = await runBashScript({
    ...ctx,
    args: ['take', 'drift-check 0a1b2c3d', '3000', '6300'],
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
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
      acquireTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
      renewTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
    },
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ctx.replace]);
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

  const releaseLog = join(ctx.tempDirectory, 'release-err');

  // the holder releases the lock during the take's first pause
  createStubBin(ctx.stubDirectory, 'sleep', {
    script: `#!/bin/bash\nbash ${toShellArg(ctx.script)} release 'drift-check 0a1b2c3d' 2>> ${toShellArg(releaseLog)}\n`,
  });

  const startMs = Date.now();

  const result = await runBashScript({
    ...ctx,
    args: ['take', 'deploy-prod 4321', '6000', '3300'],
    env: { ...ctx.env, LOCK_WAIT_DELAY: '0.1' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'hold-prod-lock: drift-check 0a1b2c3d holds the prod lock until 2099-01-01T00:50:00.000000Z; asking again in 0.1s\nhold-prod-lock: took the prod lock as deploy-prod 4321\n',
  });

  const releaseStderr = await readFile(releaseLog, 'utf8');

  expect(releaseStderr).toBe('hold-prod-lock: released the prod lock as drift-check 0a1b2c3d\n');

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '4' },
    spec: {
      holderIdentity: 'deploy-prod 4321',
      leaseDurationSeconds: 6000,
      acquireTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
      renewTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
    },
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ['sleep', '0.1'], ctx.get, ctx.replace, ctx.get, ctx.replace]);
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

  const releaseLog = join(ctx.tempDirectory, 'release-err');

  // the holder releases the lock during the take's first pause
  createStubBin(ctx.stubDirectory, 'sleep', {
    script: `#!/bin/bash\nbash ${toShellArg(ctx.script)} release 'deploy-prod 4321' 2>> ${toShellArg(releaseLog)}\n`,
  });

  const startMs = Date.now();

  const result = await runBashScript({
    ...ctx,
    args: ['take', 'drift-check 0a1b2c3d', '3000', '6300'],
    env: { ...ctx.env, LOCK_WAIT_DELAY: '0.1' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'hold-prod-lock: deploy-prod 4321 holds the prod lock until 2099-01-01T01:40:00.000000Z; asking again in 0.1s\nhold-prod-lock: took the prod lock as drift-check 0a1b2c3d\n',
  });

  const releaseStderr = await readFile(releaseLog, 'utf8');

  expect(releaseStderr).toBe('hold-prod-lock: released the prod lock as deploy-prod 4321\n');

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '4' },
    spec: {
      holderIdentity: 'drift-check 0a1b2c3d',
      leaseDurationSeconds: 3000,
      acquireTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
      renewTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
    },
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ['sleep', '0.1'], ctx.get, ctx.replace, ctx.get, ctx.replace]);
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

  const result = await runBashScript({
    ...ctx,
    args: ['take', 'drift-check 0a1b2c3d', '3000', '0'],
  });

  expect(result).toStrictEqual({
    exitCode: 75,
    stdout: '',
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

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get]);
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

  const result = await runBashScript({
    ...ctx,
    args: ['take', 'drift-check 0a1b2c3d', '3000', '0'],
  });

  expect(result).toStrictEqual({
    exitCode: 75,
    stdout: '',
    stderr: 'hold-prod-lock: deploy-prod 4321 still holds the prod lock after 0s\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ctx.replace, ctx.get]);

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

  const result = await runBashScript({
    ...ctx,
    args: ['take', 'drift-check 0a1b2c3d', '3000', '6300'],
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'Error from server (Forbidden): leases.coordination.k8s.io "cloud-prod-state" is forbidden: User "system:serviceaccount:example-ns:example-account" cannot get resource "leases" in API group "coordination.k8s.io" in the namespace "kube-system"\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get]);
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

  const result = await runBashScript({ ...ctx, args: ['release', 'deploy-prod 4321'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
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

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ctx.replace]);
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

  const result = await runBashScript({ ...ctx, args: ['release', 'deploy-prod 4321'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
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

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get]);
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

  const result = await runBashScript({ ...ctx, args: ['release', 'deploy-prod 4321'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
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

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ctx.replace, ctx.get]);
});

test('it leaves nothing to release when there is no lease', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['release', 'deploy-prod 4321'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: 'hold-prod-lock: deploy-prod 4321 does not hold the prod lock; leaving it\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get]);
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

  const result = await runBashScript({ ...ctx, args: ['check', 'deploy-prod 4321'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'hold-prod-lock: deploy-prod 4321 holds the prod lock until 2099-01-01T01:40:00.000000Z\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get]);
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

  const result = await runBashScript({ ...ctx, args: ['check', 'deploy-prod 4321'] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr:
      'hold-prod-lock: deploy-prod 4321 does not hold the prod lock; its holder is drift-check 0a1b2c3d\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get]);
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

  const result = await runBashScript({ ...ctx, args: ['check', 'deploy-prod 4321'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'hold-prod-lock: deploy-prod 4321 holds the prod lock; its lease ran out at 2026-01-01T01:40:00.000000Z, and no one took it over\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get]);
});

test('it exits 3 on a check when there is no lease', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['check', 'deploy-prod 4321'] });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr: 'hold-prod-lock: deploy-prod 4321 does not hold the prod lock; its holder is no one\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get]);
});

test('it exits 1 with kubectl s error when the api refuses a check s read', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.storeDirectory, 'forbidden'),
    'system:serviceaccount:example-ns:example-account\n',
  );

  const result = await runBashScript({ ...ctx, args: ['check', 'deploy-prod 4321'] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'Error from server (Forbidden): leases.coordination.k8s.io "cloud-prod-state" is forbidden: User "system:serviceaccount:example-ns:example-account" cannot get resource "leases" in API group "coordination.k8s.io" in the namespace "kube-system"\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get]);
});

test('it rejects a take without a whole number of lease seconds with its usage', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['take', 'deploy-prod 4321', '10m', '3300'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: hold-prod-lock.sh take <holder> <lease seconds> <wait seconds> | release <holder> | check <holder>\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it rejects a release with an empty holder with its usage', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['release', ''] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: hold-prod-lock.sh take <holder> <lease seconds> <wait seconds> | release <holder> | check <holder>\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it rejects a check without a holder with its usage', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['check'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'usage: hold-prod-lock.sh take <holder> <lease seconds> <wait seconds> | release <holder> | check <holder>\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
