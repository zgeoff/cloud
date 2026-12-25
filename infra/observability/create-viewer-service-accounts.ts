import type { Resource } from '@pulumi/pulumi';
import type { Provider } from '@pulumiverse/grafana';
import { oss } from '@pulumiverse/grafana';
import { buildViewerAccountArgs } from './build-viewer-account-args.ts';

interface ViewerServiceAccountInputs {
  readonly provider: Provider;

  // the chart that runs Grafana, so the accounts go into the Grafana that its rollout leaves
  readonly grafana: Resource;
}

// the Grafana MCP client, and the stu watcher's alerts-grafana checks
const viewerAccountNames = ['mcp-viewer', 'stu-watch'] as const;

// each account's token is minted by hand in Grafana and kept in 1Password, so no token reaches the
// Pulumi state, as docs/runbooks/observe.md says
export function createViewerServiceAccounts(
  inputs: ViewerServiceAccountInputs,
): oss.ServiceAccount[] {
  return viewerAccountNames.map(
    (name) =>
      new oss.ServiceAccount(name, buildViewerAccountArgs(name), {
        provider: inputs.provider,
        dependsOn: [inputs.grafana],
      }),
  );
}
