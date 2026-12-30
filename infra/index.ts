import { Config, secret } from '@pulumi/pulumi';
import { exposure } from '@zgeoff/cloud-topology';
import { createCluster, createClusterProvider, nixieReadinessURL } from './cluster/index.ts';
import { createEdge } from './edge/index.ts';
import { createHomeImpd, createImpd } from './impd/index.ts';
import { createIngress, createSidecarTunnel } from './ingress/index.ts';
import { buildATCDaemonEndpoints, loadInputs } from './inputs/index.ts';
import { createObservability } from './observability/index.ts';
import { createTailnet } from './tailnet/index.ts';

// the env holds .env's op:// refs, resolved through `op run`
const inputs = loadInputs(new Config(), process.env);
const accountID = inputs.accountID;
const edge = createEdge({ accountID, hostOnTailnet: inputs.hostOnTailnet });

export const domain = edge.domain;
export const zoneID = edge.zoneID;
export const backupsBucket = edge.backupsBucket;
export const edgeFirewallID = edge.edgeFirewallID;
export const geoffcloudIPv4 = edge.geoffcloudIPv4;
export const alwaysHTTPSValue = edge.alwaysHTTPSValue;
const tailnet = createTailnet();

export const tailnetPolicyID = tailnet.tailnetPolicyID;
export const hostAuthKey = tailnet.hostAuthKey;
export const impHostAuthKey = tailnet.impHostAuthKey;

// impd's secrets, tokens and images, through impd's API with the apply's own manage token
const impd =
  inputs.impd === undefined
    ? undefined
    : createImpd(
        inputs.impd,
        inputs.cluster?.stickybeak?.config.machineImage,
        inputs.cluster?.nixie?.config.modelGuestImage,
        inputs.cluster?.boxxy !== undefined,
      );

if (inputs.impd !== undefined) {
  createHomeImpd(inputs.impd);
}

// Pulumi reaches the k3s API over the tailnet with the kubeconfig from op://cloud-deploy/k3s-kubeconfig
const k3s =
  inputs.cluster === undefined
    ? undefined
    : {
        inputs: inputs.cluster,
        provider: createClusterProvider('geoffcloud', { kubeconfig: inputs.cluster.kubeconfig }),
      };

// the atc tunnel's connector runs in the gateway's pod, so the tunnel comes before the cluster
const atcTunnel =
  k3s?.inputs.atcGateway === undefined
    ? undefined
    : createSidecarTunnel(accountID, { resourceName: 'atc', tunnelName: 'geoff-cloud-atc' });

// impd's public MCP route has a tunnel of its own, whose connector is a service on the host, not a
// pod: the host reads its token from the stack output, so the name resolves to Cloudflare
const impdMCPTunnel = createSidecarTunnel(accountID, {
  resourceName: 'impz',
  tunnelName: 'geoff-cloud-impz',
});

const observability = createObservability({
  accountID,
  cluster:
    k3s === undefined
      ? undefined
      : {
          provider: k3s.provider,
          backupWebhookURL: k3s.inputs.backupWebhookURL,
          grafanaMCPToken: k3s.inputs.grafanaMCPToken,
          grafanaMCPAgentsToken: k3s.inputs.grafanaMCPAgentsToken,
          atcDaemons: buildATCDaemonEndpoints(k3s.inputs.atcGateway?.config),
          nixieReadinessURL: k3s.inputs.nixie === undefined ? undefined : nixieReadinessURL,
        },
});

const workloads =
  k3s === undefined
    ? undefined
    : createCluster(k3s.provider, {
        ...(k3s.inputs.atcGateway === undefined || atcTunnel === undefined
          ? {}
          : {
              atcGateway: { inputs: k3s.inputs.atcGateway, tunnelToken: atcTunnel.tunnelToken },
            }),
        onePasswordConnect: {
          credentials: k3s.inputs.onePasswordConnectCredentials,
        },
        ...(k3s.inputs.nixie === undefined ? {} : { nixie: k3s.inputs.nixie }),
        ...(k3s.inputs.files === undefined ? {} : { files: k3s.inputs.files }),
        ...(k3s.inputs.pepys === undefined ? {} : { pepys: k3s.inputs.pepys }),
        ...(k3s.inputs.boxxy === undefined ? {} : { boxxy: k3s.inputs.boxxy }),
        ...(observability.alertFeedGrafana === undefined
          ? {}
          : { alertFeedGrafana: observability.alertFeedGrafana }),
        ...(k3s.inputs.stickybeak === undefined ? {} : { stickybeak: k3s.inputs.stickybeak }),
        ...(impd === undefined ? {} : { impdTrustDocument: impd.identityTrustDocument }),
        ...(impd?.nixieModelGuest === undefined ? {} : { nixieModelGuest: impd.nixieModelGuest }),
        ...(impd?.stickybeakImpd === undefined ? {} : { stickybeakImpd: impd.stickybeakImpd }),
        ...(impd?.boxxyImpd === undefined ? {} : { boxxyImpd: impd.boxxyImpd }),
        zoneID: edge.zoneID,
        kubeconfig: secret(k3s.inputs.kubeconfig),
      });

const ingress = createIngress({
  accountID,
  zoneID: edge.zoneID,
  cluster: k3s?.provider,
  atcRoute: workloads?.atcGatewayRoute,
  ownerEmail: k3s?.inputs.atcGateway?.secrets.ownerEmail,
  atcTunnel,
  impdMCPHostname: readImpdMCPHostname(),
  impdMCPTunnel,
  filesRoute: workloads?.filesRoute,
  pepysRoute: workloads?.pepysRoute,
  pepysAPIRoute: workloads?.pepysAPIRoute,
  boxxyDoorRoute: workloads?.boxxyDoorRoute,
  stickybeakWebhookServiceURL: workloads?.stickybeakWebhookServiceURL,
});

export const tunnelToken = ingress.tunnelToken;
export const tunnelConfigVersion = ingress.tunnelConfigVersion;
export const atcTunnelConfigVersion = ingress.atcTunnelConfigVersion;
export const atcURL = ingress.atcURL;
export const impdMCPTunnelToken = impdMCPTunnel.tunnelToken;
export const impdMCPConfigVersion = ingress.impdMCPConfigVersion;
export const impdMCPURL = ingress.impdMCPURL;
export const filesURL = ingress.filesURL;
export const pepysWebhookURL = ingress.pepysWebhookURL;
export const pepysAPIURL = ingress.pepysAPIURL;
export const boxxyDoorURL = ingress.boxxyDoorURL;
export const stickybeakWebhookURL = ingress.stickybeakWebhookURL;
export const onePasswordConnectServiceURL = workloads?.onePasswordConnectServiceURL;
export const atcGatewayServiceURL = workloads?.atcGatewayServiceURL;
export const nixieURL = workloads?.nixieURL;
export const pepysTailnetURL = workloads?.pepysTailnetURL;
export const boxxyTailnetURL = workloads?.boxxyTailnetURL;
export const stickybeakURL = workloads?.stickybeakTailnetURL;
export const grafanaURL = observability.grafanaURL;
export const grafanaAdminPassword = observability.grafanaAdminPassword;
export const healthCheckStateBucket = observability.healthCheckStateBucket;

function readImpdMCPHostname(): string {
  const entry = exposure.entries.find((candidate) => candidate.name === 'impd-mcp');

  if (entry?.kind !== 'tunnel-hostname') {
    throw new Error('the exposure registry has no tunnel-hostname entry named impd-mcp');
  }

  return entry.hostname;
}
