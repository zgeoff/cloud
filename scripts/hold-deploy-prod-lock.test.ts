import { expect, mock, test } from 'bun:test';
import { lstatSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { holdDeployProdLock } from './hold-deploy-prod-lock.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';
import { createStubLeaseHandler } from './src/test-utils/create-stub-lease-handler.ts';

async function setupTest() {
  const temp = createTempDir('hold-deploy-prod-lock-');
  const storeDirectory = join(temp.path, 'store');
  const runnerDirectory = join(temp.path, 'runner');
  const kubeconfig = join(runnerDirectory, 'kubeconfig');

  // answers op, which exits 97 until a test gives it an answer
  const op = mock<() => StubAnswer | undefined>();

  await mkdir(join(storeDirectory, 'kube-system'), { recursive: true });
  await mkdir(runnerDirectory);

  const runner = buildStubStreamedRunner(
    (call) => (call.argv[0] === 'op' ? op() : undefined),
    createStubLeaseHandler(join(temp.path, 'bin'), storeDirectory),
  );

  return {
    runnerDirectory,
    kubeconfig,
    lease: join(storeDirectory, 'kube-system', 'cloud-prod-state.json'),
    op,
    calls: runner.calls,

    // runs the hold at a time, which a release and a usage error never read
    run: async (
      args: readonly string[],
      given: Readonly<{ now?: string; runID?: string }> = {},
    ) => {
      const printErr = mock<(text: string) => void>();

      const exitCode = await holdDeployProdLock({
        args,
        run: runner.run,
        clock: { now: () => Date.parse(given.now ?? ''), sleep: () => Promise.resolve() },
        runID: given.runID ?? '18342',
        kubeconfig,
        waitDelay: '',
        printErr,
      });

      return { exitCode, stderr: printErr.mock.calls.flat().join('') };
    },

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

  ctx.op.mockReturnValue({
    stdout: 'apiVersion: v1\nkind: Config\n',
  });

  const result = await ctx.run(['take'], { now: '2026-10-21T06:00:00Z' });

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr: 'hold-prod-lock: took the prod lock as deploy-prod 18342\n',
  });

  const written = await readFile(ctx.kubeconfig, 'utf8');
  const stats = await stat(ctx.kubeconfig);

  expect({ written, mode: stats.mode & 0o777 }).toStrictEqual({
    written: 'apiVersion: v1\nkind: Config\n',
    mode: 0o600,
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.opRead, ctx.get, ctx.create]);

  const text = await readFile(ctx.lease, 'utf8');

  const lease: unknown = JSON.parse(text);

  expect(lease).toStrictEqual({
    apiVersion: 'coordination.k8s.io/v1',
    kind: 'Lease',
    metadata: { namespace: 'kube-system', name: 'cloud-prod-state', resourceVersion: '1' },
    spec: {
      holderIdentity: 'deploy-prod 18342',
      leaseDurationSeconds: 6000,
      acquireTime: '2026-10-21T06:00:00.000000Z',
      renewTime: '2026-10-21T06:00:00.000000Z',
    },
  });
});

test('it takes back the hold that an earlier attempt of the run left', async () => {
  const ctx = await setupTest();

  ctx.op.mockReturnValue({
    stdout: 'apiVersion: v1\nkind: Config\n',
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

  const result = await ctx.run(['take'], { now: '2026-10-21T06:00:00Z' });

  expect(result).toStrictEqual({
    exitCode: 0,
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
      acquireTime: '2026-10-21T06:00:00.000000Z',
      renewTime: '2026-10-21T06:00:00.000000Z',
    },
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.opRead, ctx.get, ctx.replace]);
});

test('it leaves no kubeconfig and takes nothing when 1password does not answer', async () => {
  const ctx = await setupTest();

  // op's text for an item that is not in the vault, from community reports of op 2; 1Password's CLI
  // docs, checked on 2026-10-08 when op 2.40.0 was current, don't give it
  ctx.op.mockReturnValue({
    exitCode: 1,
    stderr:
      '[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml: could not get item cloud-deploy/k3s-kubeconfig: "k3s-kubeconfig" isn\'t an item in the "cloud-deploy" vault.\n',
  });

  const result = await ctx.run(['take'], { now: '2026-10-21T06:00:00Z' });

  expect(result).toStrictEqual({
    exitCode: 1,
    stderr:
      '[ERROR] 2026/10/07 12:00:00 could not read secret op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml: could not get item cloud-deploy/k3s-kubeconfig: "k3s-kubeconfig" isn\'t an item in the "cloud-deploy" vault.\n',
  });

  const left = await readdir(ctx.runnerDirectory);

  expect(left).toStrictEqual([]);
  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.opRead]);
});

test('it releases the run s lock and removes the kubeconfig', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.kubeconfig, 'apiVersion: v1\nkind: Config\n');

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

  const result = await ctx.run(['release']);

  expect(result).toStrictEqual({
    exitCode: 0,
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

  expect(lstatSync(ctx.kubeconfig, { throwIfNoEntry: false })).toBeUndefined();
  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get, ctx.replace]);
});

test('it does nothing on release when the job never wrote the kubeconfig', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['release']);

  expect(result).toStrictEqual({
    exitCode: 0,
    stderr: `hold-deploy-prod-lock: no kubeconfig at ${ctx.kubeconfig}, so the job never took the lock\n`,
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it refuses to run without its run id', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['take'], { runID: '' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stderr: 'hold-deploy-prod-lock: set RUN_ID\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it rejects a second argument with its usage', async () => {
  const ctx = await setupTest();
  const result = await ctx.run(['take', 'now']);

  expect(result).toStrictEqual({
    exitCode: 2,
    stderr: 'usage: hold-deploy-prod-lock.ts take|release\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});
