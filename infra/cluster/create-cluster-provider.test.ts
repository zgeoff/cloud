import { expect, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { buildMockClusterState } from '../src/test-utils/build-mock-cluster-state.ts';
import { buildMockKubeconfig } from '../src/test-utils/build-mock-kubeconfig.ts';
import { runPulumiPreview } from '../src/test-utils/run-pulumi-preview.ts';

// Bun 1.4.2's skipIf takes a boolean, so the probe for the Pulumi CLI runs at collection; CI
// installs the CLI and its plugin.
const isPulumiMissing = Bun.which('pulumi') === null;

async function setupTest(program: 'cluster-provider-program' | 'port-forward-guard-program') {
  const pulumiPath = Bun.which('pulumi');

  invariant(pulumiPath !== null, 'the Pulumi CLI is not on PATH');

  // the stack stops a preview still running at the timeout before it removes the directory
  const stack = new AsyncDisposableStack();

  onTestFinished(() => stack.disposeAsync());

  const directory = await mkdtemp(join(tmpdir(), 'create-cluster-provider-'));

  stack.defer(() => rm(directory, { recursive: true, force: true }));

  const caseDir = join(directory, 'case');

  await mkdir(join(directory, 'state'));
  await mkdir(caseDir);

  await writeFile(
    join(directory, 'Pulumi.yaml'),
    [
      `name: ${program}`,
      'runtime: bun',
      `main: ${join(import.meta.dir, '..', 'src', 'test-utils', program, 'index.ts')}`,
      '',
    ].join('\n'),
  );

  const env = {
    PATH: [dirname(pulumiPath), dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOME: homedir(),
    PULUMI_BACKEND_URL: `file://${join(directory, 'state')}`,
    PULUMI_CONFIG_PASSPHRASE: 'create-cluster-provider',
    PULUMI_SKIP_UPDATE_CHECK: 'true',
    PULUMI_DISABLE_AUTOMATIC_PLUGIN_ACQUISITION: 'true',
    GUARD_CASE_DIR: caseDir,
  };

  const init = Bun.spawnSync([pulumiPath, 'stack', 'init', 'test', '--non-interactive'], {
    cwd: directory,
    env,
  });

  invariant(init.exitCode === 0, `pulumi stack init failed: ${init.stderr.toString()}`);

  const runPreview = () => runPulumiPreview({ pulumiPath, cwd: directory, env, cleanup: stack });
  const planStep = z.object({ op: z.string(), urn: z.string() });
  const planSchema = z.object({ steps: z.array(planStep) });
  const diagnosticSchema = z.object({ message: z.string(), severity: z.string() });
  const digestSchema = z.object({ diagnostics: z.array(diagnosticSchema) });

  // a JSON preview against the recorded provider, for the server's kubeconfig
  const runRecordedPreview = (
    recorded: Readonly<Record<string, string>>,
    server: string,
    args: readonly string[],
  ) => {
    const state = buildMockClusterState({ project: program, providerInputs: recorded });

    const imported = Bun.spawnSync([pulumiPath, 'stack', 'import', '--non-interactive'], {
      cwd: directory,
      env,
      stdin: Buffer.from(JSON.stringify(state)),
    });

    invariant(imported.exitCode === 0, `pulumi stack import failed: ${imported.stderr.toString()}`);

    return runPulumiPreview({
      pulumiPath,
      cwd: directory,
      env: { ...env, CLUSTER_KUBECONFIG: buildMockKubeconfig(server) },
      args: ['--json', ...args],
      cleanup: stack,
    });
  };

  // the changes that a preview against the recorded provider plans, for the server's kubeconfig
  const readPlan = async (recorded: Readonly<Record<string, string>>, server: string) => {
    const result = await runRecordedPreview(recorded, server, []);

    invariant(result.exitCode === 0, `pulumi preview failed: ${result.output}`);

    return planSchema
      .parse(JSON.parse(result.stdout))
      .steps.map((step) => `${step.op} ${step.urn.split('::').slice(2).join(' ')}`)
      .toSorted();
  };

  // the exit code and the distinct warnings of a refreshed preview against the recorded provider,
  // for the server's kubeconfig, with more arguments to pulumi preview
  const readRefresh = async (
    recorded: Readonly<Record<string, string>>,
    server: string,
    args: readonly string[],
  ) => {
    const result = await runRecordedPreview(recorded, server, ['--refresh', ...args]);

    const warnings = digestSchema
      .parse(JSON.parse(result.stdout))
      .diagnostics.filter((diagnostic) => diagnostic.severity === 'warning')
      .map((diagnostic) => diagnostic.message.trim());

    return { exitCode: result.exitCode, warnings: [...new Set(warnings)] };
  };

  return { caseDir, runPreview, readPlan, readRefresh };
}

test.skipIf(isPulumiMissing).each([
  [
    "a Helm chart's Role that creates pods/portforward",
    'chart/templates/rbac.yaml',
    [
      'apiVersion: rbac.authorization.k8s.io/v1',
      'kind: Role',
      'metadata:',
      '  name: forward',
      'rules:',
      '  - apiGroups: [""]',
      '    resources: ["pods/portforward"]',
      '    verbs: ["create"]',
    ].join('\n'),
    'kubernetes:rbac.authorization.k8s.io/v1:Role has a rule that covers pods/portforward',
  ],
  [
    "a Helm chart's ClusterRole with every verb on every resource",
    'chart/templates/rbac.yaml',
    [
      'apiVersion: rbac.authorization.k8s.io/v1',
      'kind: ClusterRole',
      'metadata:',
      '  name: everything',
      'rules:',
      '  - apiGroups: ["*"]',
      '    resources: ["*"]',
      '    verbs: ["*"]',
    ].join('\n'),
    'kubernetes:rbac.authorization.k8s.io/v1:ClusterRole has a rule that covers pods/portforward',
  ],
  [
    'a raw Kubernetes Role that creates pods/portforward',
    'roles.json',
    JSON.stringify([
      {
        metadata: { name: 'forward', namespace: 'atc' },
        rules: [{ apiGroups: [''], resources: ['pods/portforward'], verbs: ['create'] }],
      },
    ]),
    'kubernetes:rbac.authorization.k8s.io/v1:Role has a rule that covers pods/portforward',
  ],
])(
  'it fails the preview of %s',
  async (_label: string, path: string, content: string, reason: string) => {
    const ctx = await setupTest('port-forward-guard-program');

    await mkdir(join(ctx.caseDir, 'chart', 'templates'), { recursive: true });

    await writeFile(
      join(ctx.caseDir, 'chart', 'Chart.yaml'),
      'apiVersion: v2\nname: case\nversion: 0.1.0\n',
    );

    await writeFile(join(ctx.caseDir, path), content);

    const result = await ctx.runPreview();

    expect(result.exitCode).toBe(1);

    expect(result.output).toInclude(
      `transform failed: Error: ${reason}; no RBAC object may grant pods/portforward`,
    );
  },
);

test.skipIf(isPulumiMissing)(
  "it passes the preview of a Helm chart's Role and a raw Role that read pods",
  async () => {
    const ctx = await setupTest('port-forward-guard-program');

    await mkdir(join(ctx.caseDir, 'chart', 'templates'), { recursive: true });

    await writeFile(
      join(ctx.caseDir, 'chart', 'Chart.yaml'),
      'apiVersion: v2\nname: case\nversion: 0.1.0\n',
    );

    await writeFile(
      join(ctx.caseDir, 'chart', 'templates', 'rbac.yaml'),
      [
        'apiVersion: rbac.authorization.k8s.io/v1',
        'kind: Role',
        'metadata:',
        '  name: read',
        'rules:',
        '  - apiGroups: [""]',
        '    resources: ["pods", "pods/log"]',
        '    verbs: ["get", "list", "watch"]',
      ].join('\n'),
    );

    await writeFile(
      join(ctx.caseDir, 'roles.json'),
      JSON.stringify([
        {
          metadata: { name: 'read', namespace: 'atc' },
          rules: [{ apiGroups: [''], resources: ['pods'], verbs: ['get'] }],
        },
      ]),
    );

    const result = await ctx.runPreview();

    expect(result.exitCode).toBe(0);
  },
);

// nothing listens on port 1, so no case reaches a cluster; localhost stands for the host's name, and
// 127.0.0.1 for its address
test.skipIf(isPulumiMissing)(
  'it replaces nothing when the recorded provider has no cluster identifier',
  async () => {
    const ctx = await setupTest('cluster-provider-program');

    const plan = await ctx.readPlan(
      { kubeconfig: buildMockKubeconfig('https://localhost:1') },
      'https://localhost:1',
    );

    expect(plan).toStrictEqual([
      'same pulumi:pulumi:Stack cluster-provider-program-test',
      'update pulumi:providers:kubernetes cluster',
    ]);
  },
);

// the identifier is the live stack's own, so this fails on a changed one too
test.skipIf(isPulumiMissing)(
  "it replaces nothing when the server moves from the host's name to its address",
  async () => {
    const ctx = await setupTest('cluster-provider-program');

    const plan = await ctx.readPlan(
      {
        clusterIdentifier: 'geoffcloud',
        kubeconfig: buildMockKubeconfig('https://localhost:1'),
      },
      'https://127.0.0.1:1',
    );

    expect(plan).toStrictEqual([
      'same pulumi:pulumi:Stack cluster-provider-program-test',
      'update pulumi:providers:kubernetes cluster',
    ]);
  },
);

test.skipIf(isPulumiMissing)(
  'it replaces the provider and all under it when the server moves before the identifier is recorded',
  async () => {
    const ctx = await setupTest('cluster-provider-program');

    const plan = await ctx.readPlan(
      { kubeconfig: buildMockKubeconfig('https://localhost:1') },
      'https://127.0.0.1:1',
    );

    expect(plan).toStrictEqual([
      'replace kubernetes:core/v1:PersistentVolumeClaim seeds',
      'replace kubernetes:core/v1:ServiceAccount gardener',
      'replace pulumi:providers:kubernetes cluster',
      'same pulumi:pulumi:Stack cluster-provider-program-test',
    ]);
  },
);

// The prod deploy's refreshes pass --run-program because of this case: once the host's old name
// stopped resolving, a refresh with the recorded kubeconfig found the cluster unreachable
test.skipIf(isPulumiMissing)(
  "it refreshes through the recorded provider's server when the preview runs no program",
  async () => {
    const ctx = await setupTest('cluster-provider-program');

    const refresh = await ctx.readRefresh(
      { clusterIdentifier: 'geoffcloud', kubeconfig: buildMockKubeconfig('https://localhost:1') },
      'https://127.0.0.1:1',
      [],
    );

    expect(refresh).toStrictEqual({
      exitCode: 1,
      warnings: [
        expect.toStartWith(
          'warning: configured Kubernetes cluster is unreachable: unable to load schema information from the API server: Get "https://localhost:1/openapi/v2?timeout=32s": dial tcp ',
        ),
      ],
    });
  },
);

test.skipIf(isPulumiMissing)(
  "it refreshes through the program's server when the preview runs the program",
  async () => {
    const ctx = await setupTest('cluster-provider-program');

    const refresh = await ctx.readRefresh(
      { clusterIdentifier: 'geoffcloud', kubeconfig: buildMockKubeconfig('https://localhost:1') },
      'https://127.0.0.1:1',
      ['--run-program'],
    );

    expect(refresh).toStrictEqual({
      exitCode: 1,
      warnings: [
        'warning: configured Kubernetes cluster is unreachable: unable to load schema information from the API server: Get "https://127.0.0.1:1/openapi/v2?timeout=32s": dial tcp 127.0.0.1:1: connect: connection refused',
      ],
    });
  },
);
