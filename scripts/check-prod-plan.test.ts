import { expect, mock, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkProdPlan } from './check-prod-plan.ts';
import { retryTransientPulumi } from './retry-transient-pulumi.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'check-prod-plan-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return {
    directory,
    printOut,
    printErr,

    // writes plan.json as the release job does: the preview's stdout, through the retry's --out
    writePreview: async (stdout: string) => {
      const runner = buildStubStreamedRunner(() => ({ stdout }));

      const exitCode = await retryTransientPulumi({
        args: ['-C', directory, '--out', 'plan.json', 'bun', 'run', 'preview', '--', '--json'],
        run: runner.run,
        clock: { sleep: () => Promise.resolve() },
        retryAttempts: '',
        retryDelay: '',
        printOut: () => {},
        printErr: () => {},
      });

      expect(exitCode).toBe(0);
    },
  };
}

test('it allows staging the import volume and stopping the current workloads in place', async () => {
  const ctx = await setupTest();

  const prefix = 'urn:pulumi:prod::geoff-cloud::';
  const kit = `${prefix}heynixie:k8s:Nixie$kubernetes:`;

  const steps = [
    {
      op: 'create',
      urn: `${prefix}kubernetes:core/v1:PersistentVolumeClaim::nixie-v2-data`,
    },
    { op: 'update', urn: `${kit}apps/v1:StatefulSet::nixie` },
    { op: 'update', urn: `${kit}apps/v1:Deployment::nixie-web` },
    { op: 'update', urn: `${kit}batch/v1:CronJob::nixie-backup` },
  ];

  await ctx.writePreview(JSON.stringify({ steps }));

  const result = await checkProdPlan({
    args: [join(ctx.directory, 'plan.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(result).toBe(0);
});

test('it allows the apply of a plan that only updates a workload', async () => {
  const ctx = await setupTest();

  await ctx.writePreview(
    JSON.stringify({
      steps: [
        {
          op: 'same',
          urn: 'urn:pulumi:prod::geoff-cloud::pulumi:pulumi:Stack::geoff-cloud-prod',
        },
        {
          op: 'update',
          urn: 'urn:pulumi:prod::geoff-cloud::kubernetes:apps/v1:StatefulSet::nixie',
          diffReasons: ['spec'],
        },
      ],
      changeSummary: { same: 1, update: 1 },
    }),
  );

  const exitCode = await checkProdPlan({
    args: [join(ctx.directory, 'plan.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    [
      'apply: the plan changes no tailnet policy, and deletes or replaces no namespace or Kubernetes provider\n',
    ],
  ]);

  expect(ctx.printErr).not.toHaveBeenCalled();
});

test('it allows the apply of a plan whose one change is new data in nixie-secrets', async () => {
  const ctx = await setupTest();

  await ctx.writePreview(
    JSON.stringify({
      steps: [
        {
          op: 'same',
          urn: 'urn:pulumi:prod::geoff-cloud::pulumi:pulumi:Stack::geoff-cloud-prod',
        },
        {
          op: 'replace',
          urn: 'urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:Secret::nixie-secrets',
          replaceReasons: ['data["secrets.yaml"]'],
          oldState: {
            inputs: {
              metadata: { name: 'nixie-secrets-4c1d09ae', namespace: 'nixie' },
            },
          },
          newState: {
            inputs: {
              metadata: { name: 'nixie-secrets-e83b5f27', namespace: 'nixie' },
            },
          },
        },
        {
          op: 'update',
          urn: 'urn:pulumi:prod::geoff-cloud::kubernetes:apps/v1:StatefulSet::nixie',
          diffReasons: ['spec'],
        },
      ],
      changeSummary: { same: 1, replace: 1, update: 1 },
    }),
  );

  const exitCode = await checkProdPlan({
    args: [join(ctx.directory, 'plan.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    [
      'apply: the plan changes no tailnet policy, and deletes or replaces no namespace or Kubernetes provider\n',
    ],
  ]);

  expect(ctx.printErr).not.toHaveBeenCalled();
});

test('it allows the apply of a plan that deletes and replaces resources other than the tailnet policy', async () => {
  const ctx = await setupTest();

  await ctx.writePreview(
    JSON.stringify({
      steps: [
        {
          op: 'same',
          urn: 'urn:pulumi:prod::geoff-cloud::pulumi:pulumi:Stack::geoff-cloud-prod',
        },
        {
          op: 'replace',
          urn: 'urn:pulumi:prod::geoff-cloud::onidel:index:Vm::geoffcloud',
          replaceReasons: ['image'],
        },
        {
          op: 'delete',
          urn: 'urn:pulumi:prod::geoff-cloud::cloudflare:index/dnsRecord:DnsRecord::atc',
        },
      ],
      changeSummary: { same: 1, replace: 1, delete: 1 },
    }),
  );

  const exitCode = await checkProdPlan({
    args: [join(ctx.directory, 'plan.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(0);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    [
      'apply: the plan changes no tailnet policy, and deletes or replaces no namespace or Kubernetes provider\n',
    ],
  ]);

  expect(ctx.printErr).not.toHaveBeenCalled();
});

test('it holds a plan that changes the tailnet policy and names the step', async () => {
  const ctx = await setupTest();

  await ctx.writePreview(
    JSON.stringify({
      steps: [
        {
          op: 'same',
          urn: 'urn:pulumi:prod::geoff-cloud::pulumi:pulumi:Stack::geoff-cloud-prod',
        },
        {
          op: 'update',
          urn: 'urn:pulumi:prod::geoff-cloud::tailscale:index/acl:Acl::tailnet',
          diffReasons: ['acl'],
        },
        {
          op: 'update',
          urn: 'urn:pulumi:prod::geoff-cloud::kubernetes:apps/v1:StatefulSet::nixie',
          diffReasons: ['spec'],
        },
      ],
      changeSummary: { same: 1, update: 2 },
    }),
  );

  const exitCode = await checkProdPlan({
    args: [join(ctx.directory, 'plan.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(3);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    [
      'hold: update of the tailnet policy urn:pulumi:prod::geoff-cloud::tailscale:index/acl:Acl::tailnet\n',
    ],
  ]);

  expect(ctx.printErr).not.toHaveBeenCalled();
});

test('it holds a plan that replaces the Kubernetes provider and a namespace, and names both steps', async () => {
  const ctx = await setupTest();

  await ctx.writePreview(
    JSON.stringify({
      steps: [
        {
          op: 'replace',
          urn: 'urn:pulumi:prod::geoff-cloud::pulumi:providers:kubernetes::geoffcloud',
          replaceReasons: ['kubeconfig'],
        },
        {
          op: 'replace',
          urn: 'urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:Namespace::nixie',
          replaceReasons: ['provider'],
        },
      ],
      changeSummary: { replace: 2 },
    }),
  );

  const exitCode = await checkProdPlan({
    args: [join(ctx.directory, 'plan.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(3);

  expect(ctx.printOut.mock.calls).toStrictEqual([
    [
      'hold: replace of the Kubernetes provider urn:pulumi:prod::geoff-cloud::pulumi:providers:kubernetes::geoffcloud\nhold: replace of the namespace urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:Namespace::nixie\n',
    ],
  ]);

  expect(ctx.printErr).not.toHaveBeenCalled();
});

test('it fails on a plan that lists no steps', async () => {
  const ctx = await setupTest();

  await ctx.writePreview(JSON.stringify({ changeSummary: { same: 1 } }));

  const exitCode = await checkProdPlan({
    args: [join(ctx.directory, 'plan.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);
  expect(ctx.printErr.mock.calls).toStrictEqual([['check-prod-plan: the plan lists no steps\n']]);
  expect(ctx.printOut).not.toHaveBeenCalled();
});

test('it fails on a plan with a step without an op', async () => {
  const ctx = await setupTest();

  await ctx.writePreview(
    JSON.stringify({
      steps: [
        {
          urn: 'urn:pulumi:prod::geoff-cloud::tailscale:index/acl:Acl::tailnet',
        },
      ],
    }),
  );

  const exitCode = await checkProdPlan({
    args: [join(ctx.directory, 'plan.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['check-prod-plan: the plan holds a step without an op or a URN\n'],
  ]);

  expect(ctx.printOut).not.toHaveBeenCalled();
});

test('it fails on a preview that reported an error, and prints the error', async () => {
  const ctx = await setupTest();

  await ctx.writePreview(
    JSON.stringify({
      steps: [
        {
          op: 'same',
          urn: 'urn:pulumi:prod::geoff-cloud::pulumi:pulumi:Stack::geoff-cloud-prod',
        },
      ],
      diagnostics: [
        { message: 'Previewing update (prod)', severity: 'info' },
        {
          urn: 'urn:pulumi:prod::geoff-cloud::pulumi:pulumi:Stack::geoff-cloud-prod',
          message: 'Error: the cluster mode is unset\n',
          severity: 'error',
        },
      ],
    }),
  );

  const exitCode = await checkProdPlan({
    args: [join(ctx.directory, 'plan.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    ['preview error: Error: the cluster mode is unset\n'],
  ]);

  expect(ctx.printOut).not.toHaveBeenCalled();
});

test("it prints the reason for an unreachable cluster once before the preview's errors", async () => {
  const ctx = await setupTest();

  const atc = 'urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:Namespace::atc';
  const nixie = 'urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:Namespace::nixie';

  const reason =
    'warning: configured Kubernetes cluster is unreachable: unable to load schema information from the API server: Get "https://geoffcloud:6443/openapi/v2?timeout=32s": dial tcp: lookup geoffcloud on 1.1.1.1:53: no such host\n';

  const failure =
    'error: Preview failed: failed to read resource state due to unreachable cluster. If the cluster was deleted, you can remove this resource from Pulumi state by rerunning the operation with the PULUMI_K8S_DELETE_UNREACHABLE environment variable set to "true"\n';

  // the diagnostics as a preview of pulumi-kubernetes 4.35.2 gives them, one pair per resource
  await ctx.writePreview(
    JSON.stringify({
      steps: [],
      diagnostics: [
        { urn: atc, message: reason, severity: 'warning' },
        { urn: atc, message: failure, severity: 'error' },
        { urn: nixie, message: reason, severity: 'warning' },
        { urn: nixie, message: failure, severity: 'error' },
        { urn: nixie, message: 'warning: some other warning\n', severity: 'warning' },
        { message: 'error: preview failed\n', severity: 'error' },
      ],
    }),
  );

  const exitCode = await checkProdPlan({
    args: [join(ctx.directory, 'plan.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect({
    exitCode,
    printOut: ctx.printOut.mock.calls,
    printErr: ctx.printErr.mock.calls,
  }).toStrictEqual({
    exitCode: 1,
    printOut: [],
    printErr: [
      [
        `preview warning: the Kubernetes provider could not reach https://geoffcloud:6443: dial tcp: lookup geoffcloud on 1.1.1.1:53: no such host\npreview error: ${failure.trim()}\npreview error: ${failure.trim()}\npreview error: error: preview failed\n`,
      ],
    ],
  });
});

test('it fails on a digest that is not JSON', async () => {
  const ctx = await setupTest();

  await ctx.writePreview('error: failed to load the stack\n');

  const exitCode = await checkProdPlan({
    args: [join(ctx.directory, 'plan.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [`check-prod-plan: ${join(ctx.directory, 'plan.json')} holds no preview digest\n`],
  ]);
});

test('it fails on a digest file that does not exist', async () => {
  const ctx = await setupTest();

  const exitCode = await checkProdPlan({
    args: [join(ctx.directory, 'missing.json')],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);

  expect(ctx.printErr.mock.calls).toStrictEqual([
    [`check-prod-plan: ${join(ctx.directory, 'missing.json')} holds no preview digest\n`],
  ]);
});

test.each([
  ['no arguments', []],
  ['an extra argument', ['plan.json', 'success']],
])('it rejects %s with its usage', async (_label: string, args: readonly string[]) => {
  const ctx = await setupTest();

  const exitCode = await checkProdPlan({
    args,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(2);
  expect(ctx.printErr.mock.calls).toStrictEqual([['usage: check-prod-plan.ts <preview digest>\n']]);
});
