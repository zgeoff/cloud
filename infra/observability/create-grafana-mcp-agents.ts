import type { Provider } from '@pulumi/kubernetes';
import { Deployment } from '@pulumi/kubernetes/apps/v1';
import type { Namespace } from '@pulumi/kubernetes/core/v1';
import { Secret, Service } from '@pulumi/kubernetes/core/v1';
import { NetworkPolicy } from '@pulumi/kubernetes/networking/v1';
import type { Resource } from '@pulumi/pulumi';
import { buildGrafanaMCPAgentsNetworkPolicySpec } from './build-grafana-mcp-agents-network-policy-spec.ts';
import { buildGrafanaMCPAgentsSecretArgs } from './build-grafana-mcp-agents-secret-args.ts';
import { buildGrafanaMCPAgentsServiceSpec } from './build-grafana-mcp-agents-service-spec.ts';
import { buildGrafanaMCPAgentsSpec } from './build-grafana-mcp-agents-spec.ts';
import type { GrafanaMCPAgentsTokens } from './types.ts';

// The Grafana MCP server that boxxy's bug builds read Grafana through. The lint rules refuse a `new`
// for its side effect alone, so this returns the resources.
export function createGrafanaMCPAgents(
  ns: Namespace,
  tokens: GrafanaMCPAgentsTokens,
  cluster: Provider,
): Resource[] {
  const namespace = ns.metadata.name;
  const metadata = { name: 'grafana-mcp-agents', namespace };

  const tokenSecret = new Secret(
    'grafana-mcp-agents-tokens',
    buildGrafanaMCPAgentsSecretArgs(namespace, tokens),
    { provider: cluster },
  );

  const ingress = new NetworkPolicy(
    'grafana-mcp-agents',
    { metadata, spec: buildGrafanaMCPAgentsNetworkPolicySpec() },
    { provider: cluster },
  );

  const service = new Service(
    'grafana-mcp-agents',
    { metadata, spec: buildGrafanaMCPAgentsServiceSpec() },
    { provider: cluster },
  );

  const deployment = new Deployment(
    'grafana-mcp-agents',
    { metadata, spec: buildGrafanaMCPAgentsSpec(tokenSecret.metadata.name) },
    { provider: cluster },
  );

  return [ingress, service, deployment];
}
