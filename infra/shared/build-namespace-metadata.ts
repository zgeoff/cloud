import type { ClusterNamespace } from './cluster-namespaces.ts';
import { clusterNamespaces } from './cluster-namespaces.ts';

interface NamespaceMetadata {
  readonly name: ClusterNamespace;
  readonly labels?: Readonly<Record<string, string>>;
}

// enforce refuses a pod that the level forbids, such as one on the host's network under baseline,
// which no NetworkPolicy covers; warn and audit report it too
export function buildNamespaceMetadata(name: ClusterNamespace): NamespaceMetadata {
  const level = clusterNamespaces[name].podSecurity;

  return level === 'exempt'
    ? { name }
    : {
        name,
        labels: {
          'pod-security.kubernetes.io/audit': level,
          'pod-security.kubernetes.io/enforce': level,
          'pod-security.kubernetes.io/warn': level,
        },
      };
}
