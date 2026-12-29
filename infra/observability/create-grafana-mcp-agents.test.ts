import { expect, onTestFinished, test } from 'bun:test';
import { Provider } from '@pulumi/kubernetes'; // oxlint-disable-line no-restricted-imports -- the import zones keep observability from the cluster's provider factory, and its port-forward guard matters only on a real cluster, which these mocks never reach
import { output, runtime } from '@pulumi/pulumi';
import { createNamespace } from '../shared/create-namespace.ts';
import { buildStubResourceMocks } from '../src/test-utils/build-stub-resource-mocks.ts';
import { createGrafanaMCPAgents } from './create-grafana-mcp-agents.ts';

async function setupTest() {
  const keys = {
    policy: 'kubernetes:networking.k8s.io/v1:NetworkPolicy::grafana-mcp-agents',
    service: 'kubernetes:core/v1:Service::grafana-mcp-agents',
    secret: 'kubernetes:core/v1:Secret::grafana-mcp-agents-tokens',
    deployment: 'kubernetes:apps/v1:Deployment::grafana-mcp-agents',
  };

  const stub = buildStubResourceMocks([], {
    [keys.secret]: {
      metadata: { name: 'grafana-mcp-agents-tokens-0a1b2c3d', namespace: 'observability' },
    },
  });

  await runtime.setMocks(stub.mocks, 'geoff-cloud', 'test');

  onTestFinished(() => {
    stub.release();
    runtime.resetOptions('', '', -1, '', '', false, '');
  });

  const cluster = new Provider('k3s', { kubeconfig: output('kubeconfig-for-tests') });

  return { stub, keys, cluster };
}

test('it puts the policy, the Service and the Deployment in the namespace, and gives the pod both tokens by the name Pulumi gave the Secret', async () => {
  const ctx = await setupTest();

  createGrafanaMCPAgents(
    createNamespace('observability', ctx.cluster),
    { viewer: output('glsa_viewer-token-for-tests'), caller: output('caller-token-for-tests') },
    ctx.cluster,
  );

  await ctx.stub.whenRegistered(ctx.keys.policy);
  await ctx.stub.whenRegistered(ctx.keys.service);
  await ctx.stub.whenRegistered(ctx.keys.deployment);

  expect({
    policy: ctx.stub.inputs.get(ctx.keys.policy)?.['metadata'],
    service: ctx.stub.inputs.get(ctx.keys.service)?.['metadata'],
    deployment: ctx.stub.inputs.get(ctx.keys.deployment),
  }).toMatchObject({
    policy: { name: 'grafana-mcp-agents', namespace: 'observability' },
    service: { name: 'grafana-mcp-agents', namespace: 'observability' },
    deployment: {
      metadata: { name: 'grafana-mcp-agents', namespace: 'observability' },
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
                      secretKeyRef: {
                        name: 'grafana-mcp-agents-tokens-0a1b2c3d',
                        key: 'viewer-token',
                      },
                    },
                  },
                  {
                    name: 'MCP_GRAFANA_SERVER_TOKEN',
                    valueFrom: {
                      secretKeyRef: {
                        name: 'grafana-mcp-agents-tokens-0a1b2c3d',
                        key: 'caller-token',
                      },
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
