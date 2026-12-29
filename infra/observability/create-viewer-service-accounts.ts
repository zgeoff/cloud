import type { Output, Resource } from '@pulumi/pulumi';
import type { Provider } from '@pulumiverse/grafana';
import { oss } from '@pulumiverse/grafana';
import invariant from 'tiny-invariant';
import { buildViewerAccountsArgs } from './build-viewer-accounts-args.ts';

interface ViewerServiceAccountInputs {
  readonly provider: Provider;

  // the chart that runs Grafana, so the accounts go into the Grafana that its rollout leaves
  readonly grafana: Resource;
}

interface ViewerServiceAccounts {
  readonly accounts: oss.ServiceAccount[];

  // the token the hq alert feed in boxxy's server reads Grafana with
  readonly alertFeedToken: Output<string>;
}

// mcp-viewer's and stu-watch's tokens are minted by hand into 1Password. The Pulumi state holds
// mcp-viewer's, encrypted, in the Secret of Grafana's MCP server. The apply mints the alert feed's
// token, so the state holds it, encrypted, and boxxy's Secret takes it with no hand step.
export function createViewerServiceAccounts(
  inputs: ViewerServiceAccountInputs,
): ViewerServiceAccounts {
  const named = buildViewerAccountsArgs().map((args) => ({
    name: args.name,
    account: new oss.ServiceAccount(args.name, args, {
      provider: inputs.provider,
      dependsOn: [inputs.grafana],
    }),
  }));

  const alertFeed = named.find((entry) => entry.name === 'boxxy-alert-feed')?.account;

  invariant(alertFeed, 'the Viewer accounts hold a boxxy-alert-feed account');

  const accounts = named.map((entry) => entry.account);

  // a token that never expires, as the hand-minted ones; a new name mints a new token
  const token = new oss.ServiceAccountToken(
    'boxxy-alert-feed',
    { name: 'boxxy-alert-feed', serviceAccountId: alertFeed.id },
    { provider: inputs.provider },
  );

  return { accounts, alertFeedToken: token.key };
}
