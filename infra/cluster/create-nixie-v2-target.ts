import type { Provider } from '@pulumi/kubernetes';
import { PersistentVolumeClaim } from '@pulumi/kubernetes/core/v1';
import type { Output, Resource } from '@pulumi/pulumi';

// The switch checks the applied phase on this claim before the next release runs.
export function createNixieV2Target(cluster: Provider, namespace: Output<string>, kit: Resource) {
  // local-path binds only when the offline importer mounts the claim.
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
