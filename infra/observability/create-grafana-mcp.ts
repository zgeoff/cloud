import type { Provider } from '@pulumi/kubernetes';
import { Deployment } from '@pulumi/kubernetes/apps/v1';
import type { Namespace } from '@pulumi/kubernetes/core/v1';
import { Secret, Service } from '@pulumi/kubernetes/core/v1';
import { NetworkPolicy } from '@pulumi/kubernetes/networking/v1';
import type { Output, Resource } from '@pulumi/pulumi';
import { buildGrafanaMCPNetworkPolicySpec } from './build-grafana-mcp-network-policy-spec.ts';
import { buildGrafanaMCPSecretArgs } from './build-grafana-mcp-secret-args.ts';
import { buildGrafanaMCPServiceSpec } from './build-grafana-mcp-service-spec.ts';
import { buildGrafanaMCPSpec } from './build-grafana-mcp-spec.ts';

// Grafana's MCP server, which the owner's agents on home-pc reach through the host's relay. The lint
// rules refuse a `new` for its side effect alone, so this returns the resources.
export function createGrafanaMCP(
  ns: Namespace,
  token: Output<string>,
  cluster: Provider,
): Resource[] {
  const namespace = ns.metadata.name;

  const tokenSecret = new Secret('grafana-mcp-token', buildGrafanaMCPSecretArgs(namespace, token), {
    provider: cluster,
  });

  const ingress = new NetworkPolicy(
    'grafana-mcp',
    { metadata: { name: 'grafana-mcp', namespace }, spec: buildGrafanaMCPNetworkPolicySpec() },
    { provider: cluster },
  );

  const service = new Service(
    'grafana-mcp',
    { metadata: { name: 'grafana-mcp', namespace }, spec: buildGrafanaMCPServiceSpec() },
    { provider: cluster },
  );

  // after the policy, because the server asks for no token
  const deployment = new Deployment(
    'grafana-mcp',
    {
      metadata: { name: 'grafana-mcp', namespace },
      spec: buildGrafanaMCPSpec(tokenSecret.metadata.name),
    },
    { provider: cluster, dependsOn: [ingress] },
  );

  return [service, deployment];
}
