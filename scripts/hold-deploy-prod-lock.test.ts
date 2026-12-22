import { expect, test } from 'bun:test';
import { lstatSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLeaseKubectl } from './src/test-utils/create-stub-lease-kubectl.ts';
import { isLeaseTimeWithin } from './src/test-utils/is-lease-time-within.ts';

async function setupTest() {
  const temp = createTempDir('hold-deploy-prod-lock-');
  const stubDirectory = join(temp.path, 'bin');
  const storeDirectory = join(temp.path, 'store');
  const runnerDirectory = join(temp.path, 'runner');

  await mkdir(join(storeDirectory, 'kube-system'), { recursive: true });
  await mkdir(runnerDirectory);

  createStubLeaseKubectl(stubDirectory, { storeDirectory });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'hold-deploy-prod-lock.sh'),
    commands: ['bash', 'dirname', 'jq', 'date', 'mktemp', 'mv', 'rm', 'grep', 'cat'],
    env: { RUN_ID: '18342', KUBECONFIG: join(runnerDirectory, 'kubeconfig') },
    runnerDirectory,
    lease: join(storeDirectory, 'kube-system', 'cloud-prod-state.json'),

    // the calls the script makes
    opRead: ['op', 'read', '--no-newline', 'op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml'],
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

test('it writes the kubeconfig privately and takes the lock as the run for 6000 seconds', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml'],
        stdout: 'apiVersion: v1\nkind: Config\n',
      },
    ],
  });

  const startMs = Date.now();

  const result = await runBashScript({
    ...ctx,
    args: ['take'],
    env: { ...ctx.env, OP_SERVICE_ACCOUNT_TOKEN: 'example-op-token' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: 'hold-prod-lock: took the prod lock as deploy-prod 18342\n',
  });

  const written = await readFile(ctx.env.KUBECONFIG, 'utf8');
  const stats = await stat(ctx.env.KUBECONFIG);

  expect({ written, mode: stats.mode & 0o777 }).toStrictEqual({
    written: 'apiVersion: v1\nkind: Config\n',
    mode: 0o600,
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.opRead, ctx.get, ctx.create]);

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '1' },
    spec: {
      holderIdentity: 'deploy-prod 18342',
      leaseDurationSeconds: 6000,
      acquireTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
      renewTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
    },
  });
});

test('it takes back the hold that an earlier attempt of the run left', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml'],
        stdout: 'apiVersion: v1\nkind: Config\n',
      },
    ],
  });

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '6' },
      spec: {
        holderIdentity: 'deploy-prod 18342',
        leaseDurationSeconds: 6000,
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  const startMs = Date.now();

  const result = await runBashScript({
    ...ctx,
    args: ['take'],
    env: { ...ctx.env, OP_SERVICE_ACCOUNT_TOKEN: 'example-op-token' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: 'hold-prod-lock: took the prod lock as deploy-prod 18342\n',
  });

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '7' },
    spec: {
      holderIdentity: 'deploy-prod 18342',
      leaseDurationSeconds: 6000,
      acquireTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
      renewTime: expect.toSatisfy((time) => isLeaseTimeWithin(time, startMs, Date.now())),
    },
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.opRead, ctx.get, ctx.replace]);
});

test('it leaves no kubeconfig and takes nothing when 1password does not answer', async () => {
  const ctx = await setupTest();

  // op's text for an item that is not in the vault, from community reports of op 2; 1Password's CLI
  // docs, checked on 2026-10-08 when op 2.40.0 was current, don't give it
  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: ['read', '--no-newline', 'op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml'],
        exitCode: 1,
        stderr:
          '[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml: could not get item cloud-deploy/k3s-kubeconfig: "k3s-kubeconfig" isn\'t an item in the "cloud-deploy" vault.\n',
      },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['take'],
    env: { ...ctx.env, OP_SERVICE_ACCOUNT_TOKEN: 'example-op-token' },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml: could not get item cloud-deploy/k3s-kubeconfig: "k3s-kubeconfig" isn\'t an item in the "cloud-deploy" vault.\n',
  });

  const left = await readdir(ctx.runnerDirectory);

  expect(left).toStrictEqual([]);

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.opRead]);
});

test('it releases the run s lock and removes the kubeconfig', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.env.KUBECONFIG, 'apiVersion: v1\nkind: Config\n');

  await writeFile(
    ctx.lease,
    JSON.stringify({
      apiVersion: 'coordination.k8s.io/v1',
      kind: 'Lease',
      metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '2' },
      spec: {
        holderIdentity: 'deploy-prod 18342',
        leaseDurationSeconds: 6000,
        acquireTime: '2026-10-21T05:41:00.000000Z',
        renewTime: '2026-10-21T05:41:00.000000Z',
      },
    }),
  );

  const result = await runBashScript({ ...ctx, args: ['release'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: 'hold-prod-lock: released the prod lock as deploy-prod 18342\n',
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

  expect(lstatSync(ctx.env.KUBECONFIG, { throwIfNoEntry: false })).toBeUndefined();

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get, ctx.replace]);
});

test('it does nothing on release when the job never wrote the kubeconfig', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['release'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: `hold-deploy-prod-lock: no kubeconfig at ${ctx.env.KUBECONFIG}, so the job never took the lock\n`,
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it refuses to run without its run id', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    args: ['take'],
    env: { KUBECONFIG: ctx.env.KUBECONFIG },
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'hold-deploy-prod-lock: set RUN_ID\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it rejects a second argument with its usage', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['take', 'now'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: hold-deploy-prod-lock.sh take|release\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
