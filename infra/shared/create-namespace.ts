import type { Provider } from '@pulumi/kubernetes';
import { Namespace } from '@pulumi/kubernetes/core/v1';
import { buildNamespaceMetadata } from './build-namespace-metadata.ts';
import type { PulumiNamespace } from './cluster-namespaces.ts';
import { clusterNamespaces } from './cluster-namespaces.ts';
import { createEgressDenyAll } from './create-egress-deny-all.ts';
import { createEgressDeny } from './create-egress-deny.ts';

export function createNamespace(name: PulumiNamespace, cluster: Provider): Namespace {
  // protected, because a deleted namespace takes its volume claims with it
  const namespace = new Namespace(
    name,
    { metadata: buildNamespaceMetadata(name) },
    { provider: cluster, protect: true },
  );

  if (clusterNamespaces[name].egress === 'deny') {
    createEgressDeny(name, namespace.metadata.name, cluster);
  }

  if (clusterNamespaces[name].egress === 'deny-all') {
    createEgressDenyAll(name, namespace.metadata.name, cluster);
  }

  return namespace;
}
