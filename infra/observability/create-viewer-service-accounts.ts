import type { Resource } from '@pulumi/pulumi';
import type { Provider } from '@pulumiverse/grafana';
import { oss } from '@pulumiverse/grafana';
import { buildViewerAccountsArgs } from './build-viewer-accounts-args.ts';

interface ViewerServiceAccountInputs {
  readonly provider: Provider;

  // the chart that runs Grafana, so the accounts go into the Grafana that its rollout leaves
  readonly grafana: Resource;
}

// each account's token is minted by hand in Grafana and kept in 1Password, so no token reaches the
// Pulumi state, as docs/runbooks/observe.md says
export function createViewerServiceAccounts(
  inputs: ViewerServiceAccountInputs,
): oss.ServiceAccount[] {
  return buildViewerAccountsArgs().map(
    (args) =>
      new oss.ServiceAccount(args.name, args, {
        provider: inputs.provider,
        dependsOn: [inputs.grafana],
      }),
  );
}
