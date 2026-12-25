// A service account and a volume claim on the cluster's provider, as the prod stack holds them.
// CLUSTER_KUBECONFIG holds the kubeconfig's text.
import { PersistentVolumeClaim, ServiceAccount } from '@pulumi/kubernetes/core/v1';
import { createClusterProvider } from '../../../cluster/index.ts';

const kubeconfig = process.env['CLUSTER_KUBECONFIG'];

if (kubeconfig === undefined) {
  throw new Error('set CLUSTER_KUBECONFIG to the text of a kubeconfig');
}

const provider = createClusterProvider('cluster', { kubeconfig });

const account = new ServiceAccount(
  'gardener',
  { metadata: { name: 'gardener', namespace: 'garden' } },
  { provider },
);

const claim = new PersistentVolumeClaim(
  'seeds',
  {
    metadata: { name: 'seeds', namespace: 'garden' },
    spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } },
  },
  { provider },
);

export const accountURN = account.urn;
export const claimURN = claim.urn;
