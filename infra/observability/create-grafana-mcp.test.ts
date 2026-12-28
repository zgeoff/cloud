import { expect, onTestFinished, test } from 'bun:test';
import { Provider } from '@pulumi/kubernetes'; // oxlint-disable-line no-restricted-imports -- the import zones keep observability from the cluster's provider factory, and its port-forward guard matters only on a real cluster, which these mocks never reach
import { output, runtime } from '@pulumi/pulumi';
import { createNamespace } from '../shared/create-namespace.ts';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { yieldEventLoopTurns } from '../src/test-utils/yield-event-loop-turns.ts';
import { createGrafanaMCP } from './create-grafana-mcp.ts';

async function setupTest() {
  const keys = {
    policy: 'kubernetes:networking.k8s.io/v1:NetworkPolicy::grafana-mcp',
    service: 'kubernetes:core/v1:Service::grafana-mcp',
    secret: 'kubernetes:core/v1:Secret::grafana-mcp-token',
    deployment: 'kubernetes:apps/v1:Deployment::grafana-mcp',
  };

  // a held registration stands in for a policy that the cluster has not created yet
  const stub = buildStubResourceMocks([keys.policy], {
    [keys.secret]: {
      metadata: { name: 'grafana-mcp-token-0a1b2c3d', namespace: 'observability' },
    },
  });

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const cluster = new Provider('k3s', { kubeconfig: output('kubeconfig-for-tests') });

  createGrafanaMCP(
    createNamespace('observability', cluster),
    output('glsa_viewer-token-for-tests'),
    cluster,
  );

  return { stub, keys };
}

// The server asks for no token, so a pod that starts before the policy answers every other pod.
test('it registers the Deployment only once the policy that refuses every pod is registered', async () => {
  const ctx = await setupTest();

  await ctx.stub.whenRegistered(ctx.keys.policy);
  await ctx.stub.whenRegistered(ctx.keys.secret);

  // without the dependency, the Deployment registers within a turn of the Secret
  await yieldEventLoopTurns(20);

  const registeredBeforePolicy = ctx.stub.registered.includes(ctx.keys.deployment);

  ctx.stub.releaseKey(ctx.keys.policy);

  await ctx.stub.whenRegistered(ctx.keys.deployment);

  expect(registeredBeforePolicy).toBeFalse();
});

test('it puts the policy, the Service and the Deployment in the namespace, and gives the pod the token by the name Pulumi gave the Secret', async () => {
  const ctx = await setupTest();

  ctx.stub.releaseKey(ctx.keys.policy);

  await ctx.stub.whenRegistered(ctx.keys.service);
  await ctx.stub.whenRegistered(ctx.keys.deployment);

  expect({
    policy: ctx.stub.inputs.get(ctx.keys.policy)?.['metadata'],
    service: ctx.stub.inputs.get(ctx.keys.service)?.['metadata'],
    deployment: ctx.stub.inputs.get(ctx.keys.deployment),
  }).toMatchObject({
    policy: { name: 'grafana-mcp', namespace: 'observability' },
    service: { name: 'grafana-mcp', namespace: 'observability' },
    deployment: {
      metadata: { name: 'grafana-mcp', namespace: 'observability' },
      spec: {
        template: {
          spec: {
            containers: [
              {
                env: [
                  { name: 'GRAFANA_URL' },
                  {
                    name: 'GRAFANA_SERVICE_ACCOUNT_TOKEN',
                    valueFrom: {
                      secretKeyRef: { name: 'grafana-mcp-token-0a1b2c3d', key: 'token' },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    },
  });
});
