import { expect, test } from 'bun:test';
import packageJSON from '@pulumi/kubernetes/package.json' with { type: 'json' };
import { buildMockClusterState } from './build-mock-cluster-state.ts';

test('it builds the state of the provider with the given inputs, and of a service account and a claim under it', () => {
  const state = buildMockClusterState({
    project: 'garden-shed',
    providerInputs: { clusterIdentifier: 'plot-7' },
  });

  const provider = 'urn:pulumi:test::garden-shed::pulumi:providers:kubernetes::cluster';

  expect(state.deployment.resources).toMatchObject([
    { urn: 'urn:pulumi:test::garden-shed::pulumi:pulumi:Stack::garden-shed-test' },
    {
      urn: provider,
      id: 'afba5b92-92d9-425f-82a7-d5af38a05bb0',
      inputs: { clusterIdentifier: 'plot-7', version: packageJSON.version },
      outputs: { clusterIdentifier: 'plot-7', version: packageJSON.version },
    },
    {
      urn: 'urn:pulumi:test::garden-shed::kubernetes:core/v1:ServiceAccount::gardener',
      id: 'garden/gardener',
      provider: `${provider}::afba5b92-92d9-425f-82a7-d5af38a05bb0`,
    },
    {
      urn: 'urn:pulumi:test::garden-shed::kubernetes:core/v1:PersistentVolumeClaim::seeds',
      id: 'garden/seeds',
      provider: `${provider}::afba5b92-92d9-425f-82a7-d5af38a05bb0`,
    },
  ]);
});

test('it records the provider as protected, and a protected namespace under it, when asked to', () => {
  const state = buildMockClusterState({
    project: 'garden-shed',
    providerInputs: {},
    isProviderProtected: true,
    protectedNamespace: 'greenhouse',
  });

  const provider = 'urn:pulumi:test::garden-shed::pulumi:providers:kubernetes::cluster';

  expect(state.deployment.resources).toMatchObject([
    { type: 'pulumi:pulumi:Stack' },
    { urn: provider, protect: true },
    { id: 'garden/gardener' },
    { id: 'garden/seeds' },
    {
      urn: 'urn:pulumi:test::garden-shed::kubernetes:core/v1:Namespace::greenhouse',
      id: 'greenhouse',
      provider: `${provider}::afba5b92-92d9-425f-82a7-d5af38a05bb0`,
      protect: true,
    },
  ]);
});
