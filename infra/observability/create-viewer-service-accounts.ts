import type { Resource } from '@pulumi/pulumi';
import type { Provider } from '@pulumiverse/grafana';
import { oss } from '@pulumiverse/grafana';
import { buildViewerAccountsArgs } from './build-viewer-accounts-args.ts';

interface ViewerServiceAccountInputs {
  readonly provider: Provider;

  // the chart that runs Grafana, so the accounts go into the Grafana that its rollout leaves
  readonly grafana: Resource;
}

// the tokens are minted by hand into 1Password, so none reaches the Pulumi state. The lint rules
// refuse a `new` for its side effect alone and a callback's value where void is expected, so this
// returns the accounts.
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
