import type { Output } from '@pulumi/pulumi';
import { topology } from '@zgeoff/cloud-topology';
import type { BoxxyInputs } from '../inputs/index.ts';
import { pepysWorkloads } from '../shared/pepys-workloads.ts';
import type { BoxxyAlertFeedGrafana } from '../shared/types.ts';
import { boxxyDoorPort } from './build-boxxy-spec.ts';

interface BoxxyAlertFeedInputs {
  readonly grafana: BoxxyAlertFeedGrafana;
  readonly boxxyToken: Output<string>;
}

// The server install's variables, by the name it reads each one (deploy/boxxy), for the pod's one
// Secret. The image sets BOXXY_DATA, BOXXY_PORT and PATH.
export function buildBoxxyEnv(
  inputs: Pick<BoxxyInputs, 'config' | 'secrets'>,
  hasReceiver: boolean,
  impdToken: Output<string>,
  alertFeed?: BoxxyAlertFeedInputs,
): Record<string, string | Output<string>> {
  const publicDoor = inputs.config.publicDoor;
  const secrets = inputs.secrets;

  return {
    BOXXY_REPOS: inputs.config.repos.join(','),
    BOXXY_OWNER_TOKEN: secrets.callerTokens.owner,
    BOXXY_LEAD_AGENT_TOKEN: secrets.callerTokens.leadAgent,
    BOXXY_DEPLOY_TOKEN: secrets.callerTokens.deploy,
    BOXXY_GITHUB_APP_ID: secrets.githubApp.appID,
    BOXXY_GITHUB_APP_PRIVATE_KEY: secrets.githubApp.privateKey,
    BOXXY_READ_APP_CLIENT_ID: secrets.readApp.clientID,
    BOXXY_READ_APP_INSTALLATION_ID: secrets.readApp.installationID,
    BOXXY_READ_APP_PRIVATE_KEY: secrets.readApp.privateKey,
    BOXXY_PEPYS_URL: hasReceiver ? pepysWorkloads.ingest.url : 'disabled',

    // the private API that serves the workflow feed, not the ingest address above
    BOXXY_PEPYS_API_URL: hasReceiver ? pepysWorkloads.host.url : 'disabled',
    PEPYS_BOXXY_TOKEN: secrets.pepysToken,
    BOXXY_ATC_TOKEN: secrets.atcToken,
    NOSLOP_GITHUB_APP_ID: secrets.noslopApp.appID,
    NOSLOP_GITHUB_APP_PRIVATE_KEY: secrets.noslopApp.privateKey,
    NOSLOP_GITHUB_APP_INSTALLATION_ID: secrets.noslopApp.installationID,

    // impd's API, which the server creates each review imp through
    BOXXY_IMPD_URL: `https://${topology.imp.apiHost}`,
    BOXXY_IMPD_TOKEN: impdToken,
    ...(alertFeed === undefined
      ? {}
      : {
          BOXXY_ALERT_FEED_GRAFANA_URL: alertFeed.grafana.url,
          BOXXY_ALERT_FEED_GRAFANA_TOKEN: alertFeed.grafana.token,
          BOXXY_ALERT_FEED_TOKEN: alertFeed.boxxyToken,
        }),
    ...(publicDoor === undefined
      ? {}
      : {
          BOXXY_DOOR_PUBLIC_URL: `https://${publicDoor.hostname}`,
          BOXXY_DOOR_PORT: String(boxxyDoorPort),
        }),
  };
}
