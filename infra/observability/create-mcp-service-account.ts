import type { Output, Resource } from '@pulumi/pulumi';
import { Provider, oss } from '@pulumiverse/grafana';
import { buildGrafanaProviderArgs } from './build-grafana-provider-args.ts';
import { buildMCPAccountArgs } from './build-mcp-account-args.ts';

interface MCPServiceAccountInputs {
  readonly grafanaURL: string;
  readonly adminPassword: Output<string>;

  // the chart that runs Grafana, so the account goes into the Grafana that its rollout leaves
  readonly grafana: Resource;
}

// the account's token is minted by hand in Grafana and kept in op://agents/grafana-mcp
export function createMCPServiceAccount(inputs: MCPServiceAccountInputs): oss.ServiceAccount {
  const provider = new Provider(
    'grafana',
    buildGrafanaProviderArgs(inputs.grafanaURL, inputs.adminPassword),
  );

  return new oss.ServiceAccount('mcp-viewer', buildMCPAccountArgs(), {
    provider,
    dependsOn: [inputs.grafana],
  });
}
