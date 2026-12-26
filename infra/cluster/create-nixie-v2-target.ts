import type { Provider } from '@pulumi/kubernetes';
import { PersistentVolumeClaim } from '@pulumi/kubernetes/core/v1';
import type { Output, Resource } from '@pulumi/pulumi';

// The switch checks the applied phase on this claim before the next release runs.
export function createNixieV2Target(
  cluster: Provider,
  namespace: Output<string>,
  phase: 'offline' | 'stopped',
  current: Resource,
) {
  // local-path binds only when the offline importer mounts the claim.
  const claim = new PersistentVolumeClaim(
    'nixie-v2-data',
    {
      metadata: {
        namespace,
        name: 'nixie-data',
        annotations: {
          'pulumi.com/skipAwait': 'true',
          'kubernetes.io/change-cause': `nixie.phase=${phase}`,
        },
      },
      spec: {
        accessModes: ['ReadWriteOnce'],
        storageClassName: 'local-path-retain',
        resources: { requests: { storage: '10Gi' } },
      },
    },
    { provider: cluster, dependsOn: [current], protect: true, retainOnDelete: true },
  );

  return { namespace, claim };
}
