import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLeaseKubectl } from './src/test-utils/create-stub-lease-kubectl.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('cancel-deploy-prod-update-');
  const stubDirectory = join(temp.path, 'bin');
  const storeDirectory = join(temp.path, 'store');
  const runnerDirectory = join(temp.path, 'runner');
  const infra = join(runnerDirectory, 'program', 'infra');

  await mkdir(join(storeDirectory, 'kube-system'), { recursive: true });
  await mkdir(infra, { recursive: true });

  createStubLeaseKubectl(stubDirectory, { storeDirectory });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'cancel-deploy-prod-update.sh'),
    commands: ['bash', 'dirname', 'jq', 'date', 'mktemp', 'rm', 'grep', 'cat'],
    cwd: runnerDirectory,
    env: {
      RUN_ID: '18342',
      KUBECONFIG: join(runnerDirectory, 'kubeconfig'),
      PROGRAM: 'program',
      OP_SERVICE_ACCOUNT_TOKEN: 'example-op-token',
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
    cancel: {
      argv: [
        'op',
        'run',
        '--env-file=../.env',
        '--',
        'pulumi',
        'cancel',
        '--stack',
        'prod',
        '--yes',
      ],
      cwd: infra,
      env: { OP_SERVICE_ACCOUNT_TOKEN: 'example-op-token' },
    },
  };
}

test('it cancels the prod stack s update in infra while the run holds the prod lock', async () => {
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
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [{ args: [], stdout: "The currently running update for 'prod' has been canceled!\n" }],
    recordEnv: ['OP_SERVICE_ACCOUNT_TOKEN'],
  });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { ...ctx.env, APPLY_OUTCOME: 'cancelled' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: "The currently running update for 'prod' has been canceled!\n",
    stderr:
      'hold-prod-lock: deploy-prod 18342 holds the prod lock until 2099-01-01T01:40:00.000000Z\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) =>
      call.name === 'op'
        ? { argv: [call.name, call.argv].flat(), cwd: call.cwd, env: call.env }
        : { argv: [call.name, call.argv].flat() },
    ),
  ).toStrictEqual([{ argv: ctx.get }, ctx.cancel]);
});

test('it exits with pulumi cancel s status when the cancel fails', async () => {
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
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [
      {
        args: [],
        exitCode: 255,
        stderr:
          'error: failed to load checkpoint: blob (key ".pulumi/stacks/cloud/prod.json") (code=Unknown): RequestError: send request failed\n',
      },
    ],
    recordEnv: ['OP_SERVICE_ACCOUNT_TOKEN'],
  });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { ...ctx.env, APPLY_OUTCOME: 'cancelled' },
  });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr:
      'hold-prod-lock: deploy-prod 18342 holds the prod lock until 2099-01-01T01:40:00.000000Z\nerror: failed to load checkpoint: blob (key ".pulumi/stacks/cloud/prod.json") (code=Unknown): RequestError: send request failed\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) =>
      call.name === 'op'
        ? { argv: [call.name, call.argv].flat(), cwd: call.cwd, env: call.env }
        : { argv: [call.name, call.argv].flat() },
    ),
  ).toStrictEqual([{ argv: ctx.get }, ctx.cancel]);
});

test('it cancels nothing while a drift check holds the prod lock', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.env.KUBECONFIG, 'apiVersion: v1\nkind: Config\n');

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

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { ...ctx.env, APPLY_OUTCOME: 'cancelled' },
  });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr:
      'hold-prod-lock: deploy-prod 18342 does not hold the prod lock; its holder is drift-check 0a1b2c3d\ncancel-deploy-prod-update: the job does not hold the prod lock, so it leaves the Pulumi lock to its holder\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([ctx.get]);
});

test('it cancels the update when the run s lease ran out and no one took the prod lock over', async () => {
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
        acquireTime: '2026-03-04T08:21:58.000000Z',
        renewTime: '2026-03-04T08:21:58.000000Z',
      },
    }),
  );

  createStubBin(ctx.stubDirectory, 'op', {
    answers: [{ args: [], stdout: "The currently running update for 'prod' has been canceled!\n" }],
    recordEnv: ['OP_SERVICE_ACCOUNT_TOKEN'],
  });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { ...ctx.env, REFRESH_OUTCOME: 'cancelled' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: "The currently running update for 'prod' has been canceled!\n",
    stderr:
      'hold-prod-lock: deploy-prod 18342 holds the prod lock; its lease ran out at 2026-03-04T10:01:58.000000Z, and no one took it over\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) =>
      call.name === 'op'
        ? { argv: [call.name, call.argv].flat(), cwd: call.cwd, env: call.env }
        : { argv: [call.name, call.argv].flat() },
    ),
  ).toStrictEqual([{ argv: ctx.get }, ctx.cancel]);
});

test('it cancels nothing and exits 1 with kubectl s error when the api refuses the read', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.env.KUBECONFIG, 'apiVersion: v1\nkind: Config\n');

  await writeFile(
    join(ctx.storeDirectory, 'forbidden'),
    'system:serviceaccount:example-ns:example-account\n',
  );

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { ...ctx.env, APPLY_OUTCOME: 'cancelled' },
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

test('it cancels nothing when the apply failed and the cancel came after', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.env.KUBECONFIG, 'apiVersion: v1\nkind: Config\n');

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { ...ctx.env, REFRESH_OUTCOME: 'success', APPLY_OUTCOME: 'failure' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'cancel-deploy-prod-update: the cancel stopped neither the refresh nor the apply, so no update of this run holds the Pulumi lock\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it cancels nothing when the cancel came before the refresh', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.env.KUBECONFIG, 'apiVersion: v1\nkind: Config\n');

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { ...ctx.env, REFRESH_OUTCOME: 'skipped', APPLY_OUTCOME: 'skipped' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'cancel-deploy-prod-update: the cancel stopped neither the refresh nor the apply, so no update of this run holds the Pulumi lock\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it does nothing when the job never wrote the kubeconfig', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: { ...ctx.env, APPLY_OUTCOME: 'cancelled' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: `cancel-deploy-prod-update: no kubeconfig at ${ctx.env.KUBECONFIG}, so the job never took the prod lock\n`,
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it refuses to run without the program checkout', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.env.KUBECONFIG, 'apiVersion: v1\nkind: Config\n');

  createStubBin(ctx.stubDirectory, 'op', { answers: [] });

  const result = await runBashScript({
    ...ctx,
    args: [],
    env: {
      APPLY_OUTCOME: 'cancelled',
      RUN_ID: '18342',
      KUBECONFIG: ctx.env.KUBECONFIG,
      OP_SERVICE_ACCOUNT_TOKEN: 'example-op-token',
    },
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'cancel-deploy-prod-update: set PROGRAM\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
