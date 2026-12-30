import type { Output, Resource } from '@pulumi/pulumi';
import { secret } from '@pulumi/pulumi';
import type { Provider } from '@pulumiverse/grafana';
import { oss } from '@pulumiverse/grafana';
import invariant from 'tiny-invariant';
import { buildViewerAccountsArgs } from './build-viewer-accounts-args.ts';

interface ViewerServiceAccountInputs {
  readonly provider: Provider;

  // the chart that runs Grafana, so the accounts go into the Grafana that its rollout leaves
  readonly grafana: Resource;
}

// Returns the token of the boxxy alert feed's account, which Pulumi mints, so the state holds it,
// encrypted. The other accounts' tokens are minted by hand into 1Password.
export function createViewerServiceAccounts(inputs: ViewerServiceAccountInputs): Output<string> {
  const accounts = buildViewerAccountsArgs().map((args) => ({
    name: args.name,
    account: new oss.ServiceAccount(args.name, args, {
      provider: inputs.provider,
      dependsOn: [inputs.grafana],
    }),
  }));

  const alertFeed = accounts.find((entry) => entry.name === 'boxxy-alert-feed')?.account;

  invariant(alertFeed, 'Grafana needs a Viewer account for the boxxy alert feed');

  const token = new oss.ServiceAccountToken(
    'boxxy-alert-feed',
    { name: 'boxxy-alert-feed', serviceAccountId: alertFeed.id },
    { provider: inputs.provider },
  );

  return secret(token.key);
}
