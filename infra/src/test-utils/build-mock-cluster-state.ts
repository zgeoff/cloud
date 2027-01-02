import packageJSON from '@pulumi/kubernetes/package.json' with { type: 'json' };

interface MockClusterStateOptions {
  readonly project: string;

  // the provider's recorded inputs, beside the plugin version
  readonly providerInputs: Readonly<Record<string, string>>;

  // whether the state records the provider as protected
  readonly isProviderProtected?: boolean;

  // a protected namespace that the state records beside the other objects
  readonly protectedNamespace?: string;
}

const stack = 'test';
const providerID = 'afba5b92-92d9-425f-82a7-d5af38a05bb0';

// The state that an apply of cluster-provider-program leaves. The fields follow what
// `pulumi stack export` of Pulumi 3.276.0 printed on 2026-12-25 after an apply to k3s with
// pulumi-kubernetes 4.35.1, less the timestamps and the source positions.
export function buildMockClusterState(options: Readonly<MockClusterStateOptions>) {
  const buildURN = (type: string, name: string) =>
    `urn:pulumi:${stack}::${options.project}::${type}::${name}`;

  const root = buildURN('pulumi:pulumi:Stack', `${options.project}-${stack}`);
  const provider = buildURN('pulumi:providers:kubernetes', 'cluster');
  const providerInputs = { ...options.providerInputs, version: packageJSON.version };

  const buildObject = (name: string, id: string, inputs: Readonly<Record<string, unknown>>) => {
    const type = `kubernetes:core/v1:${String(inputs['kind'])}`;

    return {
      urn: buildURN(type, name),
      custom: true,
      id,
      type,
      inputs,
      outputs: { ...inputs, __initialApiVersion: 'v1', __inputs: inputs },
      parent: root,
      provider: `${provider}::${providerID}`,
    };
  };

  const namespaces =
    options.protectedNamespace === undefined
      ? []
      : [
          {
            ...buildObject(options.protectedNamespace, options.protectedNamespace, {
              apiVersion: 'v1',
              kind: 'Namespace',
              metadata: { name: options.protectedNamespace },
            }),
            protect: true,
          },
        ];

  return {
    version: 3,
    deployment: {
      manifest: { time: '2026-12-25T00:49:41Z', magic: '', version: '' },
      resources: [
        { urn: root, custom: false, type: 'pulumi:pulumi:Stack' },
        {
          urn: provider,
          custom: true,
          id: providerID,
          type: 'pulumi:providers:kubernetes',
          inputs: providerInputs,
          outputs: providerInputs,
          parent: root,
          protect: options.isProviderProtected ?? false,
        },
        buildObject('gardener', 'garden/gardener', {
          apiVersion: 'v1',
          kind: 'ServiceAccount',
          metadata: { name: 'gardener', namespace: 'garden' },
        }),
        buildObject('seeds', 'garden/seeds', {
          apiVersion: 'v1',
          kind: 'PersistentVolumeClaim',
          metadata: { name: 'seeds', namespace: 'garden' },
          spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } },
        }),
        ...namespaces,
      ],
    },
  };
}
