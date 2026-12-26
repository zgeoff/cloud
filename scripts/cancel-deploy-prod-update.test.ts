import { expect, mock, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { cancelDeployProdUpdate } from './cancel-deploy-prod-update.ts';
import { probeDirectory } from './probe-directory.ts';
import { buildStubOpRunEnv } from './src/test-utils/build-stub-op-run-env.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';
import { createStubLeaseHandler } from './src/test-utils/create-stub-lease-handler.ts';

async function setupTest() {
  const temp = createTempDir('cancel-deploy-prod-update-');
  const storeDirectory = join(temp.path, 'store');
  const program = join(temp.path, 'program');
  const infra = join(program, 'infra');
  const kubeconfig = join(temp.path, 'kubeconfig');
  const envFile = join(program, '.env');
  const env = { PATH: '/usr/bin:/bin', ONIDEL_API_KEY: 'onidel-key-1234' };

  // answers pulumi, which exits 97 until a test gives it an answer
  const pulumi = mock<() => StubAnswer | undefined>();

  await mkdir(join(storeDirectory, 'kube-system'), { recursive: true });
  await mkdir(infra, { recursive: true });

  const runner = buildStubStreamedRunner(
    buildStubOpRunEnv(envFile, env),
    (call) => (call.argv[0] === 'pulumi' ? pulumi() : undefined),
    createStubLeaseHandler(join(temp.path, 'bin'), storeDirectory),
  );

  return {
    storeDirectory,
    kubeconfig,
    lease: join(storeDirectory, 'kube-system', 'cloud-prod-state.json'),
    pulumi,
    calls: runner.calls,
    run: async (
      given: Readonly<{
        refreshOutcome?: string;
        applyOutcome?: string;
        program?: string;
        githubActions?: string;
      }>,
    ) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const exitCode = await cancelDeployProdUpdate({
        run: runner.run,
        clock: { now: () => Date.parse('2026-10-21T06:00:00Z'), sleep: () => Promise.resolve() },
        readText: (path) =>
          path === envFile
            ? Promise.resolve('ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n')
            : Promise.reject(new Error(`ENOENT: no such file or directory, open '${path}'`)),
        probeDirectory,
        runID: '18342',
        kubeconfig,
        program,
        githubActions: 'true',
        refreshOutcome: '',
        applyOutcome: '',
        printOut,
        printErr,
        ...given,
      });

      return {
        exitCode,
        stdout: printOut.mock.calls.flat().join(''),
        stderr: printErr.mock.calls.flat().join(''),
      };
    },

    // the calls the script makes
    mask: {
      argv: [
        'op',
        'run',
        '--no-masking',
        `--env-file=${envFile}`,
        '--',
        'bun',
        '--print',
        'JSON.stringify(process.env)',
      ],
      options: {},
    },

    // the masks on stdout with their count, and on stderr alone
    masks: `::add-mask::onidel-key-1234\nmask-deploy-secrets: masked 1 of the 1 values in ${envFile}\n`,
    errMasks: '::add-mask::onidel-key-1234\n',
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

    // in the environment of the one resolve of the env file, with no op run of its own
    cancel: {
      argv: ['pulumi', 'cancel', '--stack', 'prod', '--yes'],
      options: { cwd: infra, env },
    },
  };
}

test('it cancels the prod stack s update in infra while the run holds the prod lock', async () => {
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
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  ctx.pulumi.mockReturnValue({
    stdout: "The currently running update for 'prod' has been canceled!\n",
  });

  const result = await ctx.run({ applyOutcome: 'cancelled' });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.masks}The currently running update for 'prod' has been canceled!\n`,
    stderr: `hold-prod-lock: deploy-prod 18342 holds the prod lock until 2099-01-01T01:40:00.000000Z\n${ctx.errMasks}`,
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    { argv: ctx.get, options: {} },
    ctx.mask,
    ctx.cancel,
  ]);
});

test('it exits with pulumi cancel s status when the cancel fails', async () => {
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
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  ctx.pulumi.mockReturnValue({
    exitCode: 255,
    stderr:
      'error: failed to load checkpoint: blob (key ".pulumi/stacks/cloud/prod.json") (code=Unknown): RequestError: send request failed\n',
  });

  const result = await ctx.run({ applyOutcome: 'cancelled' });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: ctx.masks,
    stderr: `hold-prod-lock: deploy-prod 18342 holds the prod lock until 2099-01-01T01:40:00.000000Z\n${ctx.errMasks}error: failed to load checkpoint: blob (key ".pulumi/stacks/cloud/prod.json") (code=Unknown): RequestError: send request failed\n`,
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    { argv: ctx.get, options: {} },
    ctx.mask,
    ctx.cancel,
  ]);
});

test('it cancels nothing outside github actions, where nothing would hide the values', async () => {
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
        acquireTime: '2099-01-01T00:00:00.000000Z',
        renewTime: '2099-01-01T00:00:00.000000Z',
      },
    }),
  );

  const result = await ctx.run({ applyOutcome: 'cancelled', githubActions: '' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      'hold-prod-lock: deploy-prod 18342 holds the prod lock until 2099-01-01T01:40:00.000000Z\nmask-deploy-secrets: GITHUB_ACTIONS is not true, so no runner would hide the values\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it cancels nothing while a drift check holds the prod lock', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.kubeconfig, 'apiVersion: v1\nkind: Config\n');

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

  const result = await ctx.run({ applyOutcome: 'cancelled' });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: '',
    stderr:
      'hold-prod-lock: deploy-prod 18342 does not hold the prod lock; its holder is drift-check 0a1b2c3d\ncancel-deploy-prod-update: the job does not hold the prod lock, so it leaves the Pulumi lock to its holder\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it cancels the update when the run s lease ran out and no one took the prod lock over', async () => {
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
        acquireTime: '2026-03-04T08:21:58.000000Z',
        renewTime: '2026-03-04T08:21:58.000000Z',
      },
    }),
  );

  ctx.pulumi.mockReturnValue({
    stdout: "The currently running update for 'prod' has been canceled!\n",
  });

  const result = await ctx.run({ refreshOutcome: 'cancelled' });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.masks}The currently running update for 'prod' has been canceled!\n`,
    stderr: `hold-prod-lock: deploy-prod 18342 holds the prod lock; its lease ran out at 2026-03-04T10:01:58.000000Z, and no one took it over\n${ctx.errMasks}`,
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    { argv: ctx.get, options: {} },
    ctx.mask,
    ctx.cancel,
  ]);
});

test('it cancels nothing and exits 1 with kubectl s error when the api refuses the read', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.kubeconfig, 'apiVersion: v1\nkind: Config\n');

  await writeFile(
    join(ctx.storeDirectory, 'forbidden'),
    'system:serviceaccount:example-ns:example-account\n',
  );

  const result = await ctx.run({ applyOutcome: 'cancelled' });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'Error from server (Forbidden): leases.coordination.k8s.io "cloud-prod-state" is forbidden: User "system:serviceaccount:example-ns:example-account" cannot get resource "leases" in API group "coordination.k8s.io" in the namespace "kube-system"\n',
  });

  expect(ctx.calls.map((call) => call.argv)).toStrictEqual([ctx.get]);
});

test('it cancels nothing when the apply failed and the cancel came after', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.kubeconfig, 'apiVersion: v1\nkind: Config\n');

  const result = await ctx.run({ refreshOutcome: 'success', applyOutcome: 'failure' });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'cancel-deploy-prod-update: the cancel stopped neither the refresh nor the apply, so no update of this run holds the Pulumi lock\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it cancels nothing when the cancel came before the refresh', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.kubeconfig, 'apiVersion: v1\nkind: Config\n');

  const result = await ctx.run({ refreshOutcome: 'skipped', applyOutcome: 'skipped' });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr:
      'cancel-deploy-prod-update: the cancel stopped neither the refresh nor the apply, so no update of this run holds the Pulumi lock\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it does nothing when the job never wrote the kubeconfig', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({ applyOutcome: 'cancelled' });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: `cancel-deploy-prod-update: no kubeconfig at ${ctx.kubeconfig}, so the job never took the prod lock\n`,
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it refuses to run without the program checkout', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.kubeconfig, 'apiVersion: v1\nkind: Config\n');

  const result = await ctx.run({ applyOutcome: 'cancelled', program: '' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'cancel-deploy-prod-update: set PROGRAM\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});
