import { Provider } from '@pulumi/kubernetes';
import type { ProviderArgs } from '@pulumi/kubernetes';
import { registerPortForwardGuard } from './register-port-forward-guard.ts';

// Which cluster the provider's resources live on. Without it, pulumi-kubernetes takes a new server
// address in the kubeconfig for a new cluster, and replaces the provider and every resource under
// it. A new value replaces them all too, so keep it when the host's name or address changes.
const clusterIdentifier = 'geoffcloud';

export function createClusterProvider(
  name: string,
  args: Omit<ProviderArgs, 'clusterIdentifier'>,
): Provider {
  // first, because a stack transform sees only the resources registered after it
  registerPortForwardGuard();

  // protected, because a replaced or deleted provider takes every resource under it
  return new Provider(name, { ...args, clusterIdentifier }, { protect: true });
}
