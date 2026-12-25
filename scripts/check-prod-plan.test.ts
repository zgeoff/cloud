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

test("it prints the reason for an unreachable cluster once before the preview's errors", async () => {
  const ctx = await setupTest();

  const atc = 'urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:Namespace::atc';
  const nixie = 'urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:Namespace::nixie';

  const reason =
    'warning: configured Kubernetes cluster is unreachable: unable to load schema information from the API server: Get "https://geoffcloud:6443/openapi/v2?timeout=32s": dial tcp: lookup geoffcloud on 1.1.1.1:53: no such host\n';

  const failure =
    'error: Preview failed: failed to read resource state due to unreachable cluster. If the cluster was deleted, you can remove this resource from Pulumi state by rerunning the operation with the PULUMI_K8S_DELETE_UNREACHABLE environment variable set to "true"\n';

  // the diagnostics as a preview of pulumi-kubernetes 4.35.2 gives them, one pair per resource
  await writeFile(
    join(ctx.directory, 'plan.json'),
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

// each reason that pulumi-kubernetes 4.35.2 gives, in provider/pkg/provider/provider.go's Configure
test.each([
  [
    'a refused dial',
    'unable to load schema information from the API server: Get "https://127.0.0.1:1/openapi/v2?timeout=32s": dial tcp 127.0.0.1:1: connect: connection refused',
    'the Kubernetes provider could not reach https://127.0.0.1:1: dial tcp 127.0.0.1:1: connect: connection refused',
  ],
  [
    'a timed-out dial',
    'unable to load schema information from the API server: Get "https://100.69.47.33:6443/openapi/v2?timeout=32s": dial tcp 100.69.47.33:6443: i/o timeout',
    'the Kubernetes provider could not reach https://100.69.47.33:6443: dial tcp 100.69.47.33:6443: i/o timeout',
  ],
  [
    "an API server's answer shaped like a dial error",
    'unable to load schema information from the API server: Get "https://cluster.example/openapi/v2": dial tcp fixture-secret',
    'the Kubernetes provider could not load the API server’s schema',
  ],
  [
    "the API server's answer, which can quote what it was sent",
    'unable to load schema information from the API server: the server has asked for the client to provide credentials token=fixture-secret',
    'the Kubernetes provider could not load the API server’s schema',
  ],
  [
    'a kubeconfig it cannot parse',
    'failed to parse kubeconfig data in `kubernetes:config:kubeconfig`- yaml: line 3: token=fixture-secret',
    'the Kubernetes provider could not parse its kubeconfig',
  ],
  [
    'a client configuration it cannot load',
    'unable to load Kubernetes client configuration from kubeconfig file. token=fixture-secret',
    'the Kubernetes provider could not load a client configuration from its kubeconfig',
  ],
])(
  'it prints only a safe reason for an unreachable cluster from %s',
  async (_label: string, given: string, printed: string) => {
    const ctx = await setupTest();

    await writeFile(
      join(ctx.directory, 'plan.json'),
      JSON.stringify({
        steps: [],
        diagnostics: [
          {
            message: `warning: configured Kubernetes cluster is unreachable: ${given}\n`,
            severity: 'warning',
          },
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
      printErr: [[`preview warning: ${printed}\npreview error: error: preview failed\n`]],
    });
  },
);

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
