import { secret } from '@pulumi/pulumi';
import type { Output } from '@pulumi/pulumi';
import { readPepysRouteTable } from '../shared/read-pepys-route-table.ts';
import { loadATCGatewayInputs } from './load-atc-gateway-inputs.ts';
import { loadBoxxyInputs } from './load-boxxy-inputs.ts';
import { loadFilesInputs } from './load-files-inputs.ts';
import { loadNixieInputs } from './load-nixie-inputs.ts';
import { loadPepysInputs } from './load-pepys-inputs.ts';
import { loadStickybeakInputs } from './load-stickybeak-inputs.ts';
import { requireKubeconfig } from './require-kubeconfig.ts';
import { requireOnePasswordConnectCredentials } from './require-onepassword-connect-credentials.ts';
import { requireVariable } from './require-variable.ts';
import type {
  ATCGatewayInputs,
  BoxxyInputs,
  Environment,
  FilesInputs,
  NixieInputs,
  PepysInputs,
  StackConfig,
  StickybeakInputs,
} from './types.ts';

interface ClusterConfigInputs {
  readonly kubeconfig: string;
  readonly atcGateway?: ATCGatewayInputs;
  readonly nixie?: NixieInputs;
  readonly files?: FilesInputs;
  readonly pepys?: PepysInputs;
  readonly boxxy?: BoxxyInputs;
  readonly stickybeak?: StickybeakInputs;

  // the 1Password Connect server's credentials file
  readonly onePasswordConnectCredentials: Output<string>;

  // the Viewer token that Grafana's MCP server reads Grafana with
  readonly grafanaMCPToken: Output<string>;

  // the token that boxxy's bug builds send to their Grafana MCP server, which impd's broker adds
  readonly grafanaMCPAgentsToken: Output<string>;

  // the Discord webhook of the owner's backup channel, the one place Grafana posts alerts
  readonly backupWebhookURL: Output<string>;
}

// checked at the top of the program, so a missing value fails before any resource registers
// instead of planning to delete the cluster's resources
export function loadClusterInputs(
  stackConfig: Pick<StackConfig, 'get' | 'getObject' | 'getSecret'>,
  env: Environment,
): ClusterConfigInputs | undefined {
  const kubeconfig = requireKubeconfig(stackConfig.get('cluster'), env);

  if (kubeconfig === undefined) {
    return undefined;
  }

  // the Connect credentials first, so a missing file fails before the gateway's config
  const onePasswordConnectCredentials = secret(requireOnePasswordConnectCredentials(env));

  const grafanaMCPToken = secret(
    requireVariable(
      env,
      'GRAFANA_MCP_TOKEN',
      "Grafana's MCP server reads Grafana with it; run through `op run --env-file=../.env`",
    ),
  );

  const grafanaMCPAgentsToken = secret(
    requireVariable(
      env,
      'GRAFANA_MCP_AGENTS_TOKEN',
      "boxxy's bug builds sign in to their Grafana MCP server with it; run through `op run --env-file=../.env`",
    ),
  );

  const backupWebhookURL = secret(
    requireVariable(
      env,
      'ALERT_BACKUP_WEBHOOK_URL',
      "Grafana posts owner alerts to the owner's backup channel with it; run through `op run --env-file=../.env`",
    ),
  );

  const atcGateway = loadATCGatewayInputs(stackConfig, env);

  const backupImage =
    atcGateway.atcGateway === undefined
      ? undefined
      : {
          reference: atcGateway.atcGateway.config.backupImage,
          pullCredential: atcGateway.atcGateway.secrets.pullCredential,
        };

  return {
    kubeconfig,
    onePasswordConnectCredentials,
    grafanaMCPToken,
    grafanaMCPAgentsToken,
    backupWebhookURL,
    ...atcGateway,
    ...loadNixieInputs(stackConfig, env, backupImage?.pullCredential),
    ...loadFilesInputs(stackConfig, env, backupImage),

    // The previous image stays pinned until the new image passes its build and the pin lands.
    ...loadPepysInputs(stackConfig, env, [
      ...readPepysRouteTable().secretVariables,
      'PEPYS_BOXXY_SIGNING_SECRET',
    ]),
    ...loadBoxxyInputs(stackConfig, env, backupImage),
    ...loadStickybeakInputs(stackConfig, env),
  };
}
