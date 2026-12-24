import type { Resource } from '@pulumi/pulumi';
import type { Provider } from '@pulumiverse/grafana';
import { oss } from '@pulumiverse/grafana';
import { buildMCPAccountArgs } from './build-mcp-account-args.ts';

interface MCPServiceAccountInputs {
  readonly provider: Provider;

  // the chart that runs Grafana, so the account goes into the Grafana that its rollout leaves
  readonly grafana: Resource;
}

// the account's token is minted by hand in Grafana and kept in op://agents/grafana-mcp
export function createMCPServiceAccount(inputs: MCPServiceAccountInputs): oss.ServiceAccount {
  return new oss.ServiceAccount('mcp-viewer', buildMCPAccountArgs(), {
    provider: inputs.provider,
    dependsOn: [inputs.grafana],
  });
}
