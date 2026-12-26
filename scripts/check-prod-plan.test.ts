import { expect, mock, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkProdPlan } from './check-prod-plan.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'check-prod-plan-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return { directory, printOut, printErr };
}

test('it allows staging the import volume and stopping the current workloads in place', async () => {
  const ctx = await setupTest();

  const path = join(ctx.directory, 'plan.json');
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

  await writeFile(path, JSON.stringify({ steps }));

  const result = await checkProdPlan({
    args: [path],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(result).toBe(0);
});

test('it allows the apply of a plan that only updates a workload', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.directory, 'plan.json'),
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

  await writeFile(
    join(ctx.directory, 'plan.json'),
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

  await writeFile(
    join(ctx.directory, 'plan.json'),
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

  await writeFile(
    join(ctx.directory, 'plan.json'),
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

  await writeFile(
    join(ctx.directory, 'plan.json'),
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

  await writeFile(join(ctx.directory, 'plan.json'), JSON.stringify({ changeSummary: { same: 1 } }));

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

  await writeFile(
    join(ctx.directory, 'plan.json'),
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

  await writeFile(
    join(ctx.directory, 'plan.json'),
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

test('it fails on a digest that is not JSON', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.directory, 'plan.json'), 'error: failed to load the stack\n');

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
