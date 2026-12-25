import type { Resource } from '@pulumi/pulumi';
import type { Provider } from '@pulumiverse/grafana';
import { oss } from '@pulumiverse/grafana';
import { buildViewerAccountArgs } from './build-viewer-account-args.ts';

interface ViewerServiceAccountInputs {
  // the Pulumi resource name and the Grafana account name, so mcp-viewer keeps its URN
  readonly name: string;

  readonly provider: Provider;

  // the chart that runs Grafana, so the account goes into the Grafana that its rollout leaves
  readonly grafana: Resource;
}

// each Viewer account's token is minted by hand in Grafana and kept only in 1Password, as
// docs/runbooks/observe.md says, so no token sits in Pulumi state
export function createViewerServiceAccount(inputs: ViewerServiceAccountInputs): oss.ServiceAccount {
  return new oss.ServiceAccount(inputs.name, buildViewerAccountArgs(inputs.name), {
    provider: inputs.provider,
    dependsOn: [inputs.grafana],
  });
}
