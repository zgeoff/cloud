import type { Provider } from '@pulumi/kubernetes';
import { PersistentVolumeClaim } from '@pulumi/kubernetes/core/v1';
import type { Output, Resource } from '@pulumi/pulumi';

export function createNixieV2Target(cluster: Provider, namespace: Output<string>, kit: Resource) {
  // Keep the existing claim and its annotations across releases.
  const claim = new PersistentVolumeClaim(
    'nixie-v2-data',
    {
      metadata: {
        namespace,
        name: 'nixie-data',
        annotations: {
          'pulumi.com/skipAwait': 'true',
          'kubernetes.io/change-cause': 'nixie.phase=v2',
        },
      },
      spec: {
        accessModes: ['ReadWriteOnce'],
        storageClassName: 'local-path-retain',
        resources: { requests: { storage: '10Gi' } },
      },
    },
    { provider: cluster, dependsOn: [kit], protect: true, retainOnDelete: true },
  );

  return { namespace, claim };
}
