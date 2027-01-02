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

  // widened, because the inferred type of an object's inputs holds none of its kind's fields
  const widened: unknown = state;

  expect(widened).toStrictEqual({
    version: 3,
    deployment: {
      manifest: { time: '2026-12-25T00:49:41Z', magic: '', version: '' },
      resources: [
        {
          urn: 'urn:pulumi:test::garden-shed::pulumi:pulumi:Stack::garden-shed-test',
          custom: false,
          type: 'pulumi:pulumi:Stack',
        },
        {
          urn: provider,
          custom: true,
          id: 'afba5b92-92d9-425f-82a7-d5af38a05bb0',
          type: 'pulumi:providers:kubernetes',
          inputs: { version: packageJSON.version },
          outputs: { version: packageJSON.version },
          parent: 'urn:pulumi:test::garden-shed::pulumi:pulumi:Stack::garden-shed-test',
          protect: true,
        },
        {
          urn: 'urn:pulumi:test::garden-shed::kubernetes:core/v1:ServiceAccount::gardener',
          custom: true,
          id: 'garden/gardener',
          type: 'kubernetes:core/v1:ServiceAccount',
          inputs: {
            apiVersion: 'v1',
            kind: 'ServiceAccount',
            metadata: { name: 'gardener', namespace: 'garden' },
          },
          outputs: {
            apiVersion: 'v1',
            kind: 'ServiceAccount',
            metadata: { name: 'gardener', namespace: 'garden' },
            __initialApiVersion: 'v1',
            __inputs: {
              apiVersion: 'v1',
              kind: 'ServiceAccount',
              metadata: { name: 'gardener', namespace: 'garden' },
            },
          },
          parent: 'urn:pulumi:test::garden-shed::pulumi:pulumi:Stack::garden-shed-test',
          provider: `${provider}::afba5b92-92d9-425f-82a7-d5af38a05bb0`,
        },
        {
          urn: 'urn:pulumi:test::garden-shed::kubernetes:core/v1:PersistentVolumeClaim::seeds',
          custom: true,
          id: 'garden/seeds',
          type: 'kubernetes:core/v1:PersistentVolumeClaim',
          inputs: {
            apiVersion: 'v1',
            kind: 'PersistentVolumeClaim',
            metadata: { name: 'seeds', namespace: 'garden' },
            spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } },
          },
          outputs: {
            apiVersion: 'v1',
            kind: 'PersistentVolumeClaim',
            metadata: { name: 'seeds', namespace: 'garden' },
            spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } },
            __initialApiVersion: 'v1',
            __inputs: {
              apiVersion: 'v1',
              kind: 'PersistentVolumeClaim',
              metadata: { name: 'seeds', namespace: 'garden' },
              spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } },
            },
          },
          parent: 'urn:pulumi:test::garden-shed::pulumi:pulumi:Stack::garden-shed-test',
          provider: `${provider}::afba5b92-92d9-425f-82a7-d5af38a05bb0`,
        },
        {
          urn: 'urn:pulumi:test::garden-shed::kubernetes:core/v1:Namespace::greenhouse',
          custom: true,
          id: 'greenhouse',
          type: 'kubernetes:core/v1:Namespace',
          inputs: { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'greenhouse' } },
          outputs: {
            apiVersion: 'v1',
            kind: 'Namespace',
            metadata: { name: 'greenhouse' },
            __initialApiVersion: 'v1',
            __inputs: { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'greenhouse' } },
          },
          parent: 'urn:pulumi:test::garden-shed::pulumi:pulumi:Stack::garden-shed-test',
          provider: `${provider}::afba5b92-92d9-425f-82a7-d5af38a05bb0`,
          protect: true,
        },
      ],
    },
  });
});
