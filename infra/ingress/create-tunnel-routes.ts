import { DnsRecord, ZeroTrustTunnelCloudflaredConfig } from '@pulumi/cloudflare';
import type { Output } from '@pulumi/pulumi';
import type { TunnelRoute } from './build-tunnel-ingresses.ts';
import { buildTunnelRouteSpecs } from './build-tunnel-route-specs.ts';
import type {
  GatewayIngress,
  ImpdMCPIngress,
  SignInIngress,
  TunnelRecordSpec,
} from './build-tunnel-route-specs.ts';

interface TunnelRoutesInputs {
  readonly accountID: string;
  readonly zoneID: Output<string>;
  readonly tunnelID: Output<string>;

  readonly gateway?: GatewayIngress | undefined;

  // impd's public MCP route, on a tunnel whose connector runs on the host
  readonly impdMCP?: ImpdMCPIngress | undefined;

  // set only with the files service
  readonly files?: TunnelRoute | undefined;

  // set only with pepys, while a route of its deployment is public
  readonly pepys?: TunnelRoute | undefined;

  // set only while pepys's API serves /mcp on its public hostname
  readonly pepysAPI?: SignInIngress | undefined;

  // set only while the boxxy server's public door serves /mcp on its public hostname
  readonly boxxyDoor?: SignInIngress | undefined;

  // set only with stickybeak: the in-cluster URL of its webhook listener
  readonly stickybeakWebhookServiceURL?: Output<string> | undefined;
}

interface TunnelRoutesOutputs {
  readonly configVersion: Output<number>;
  readonly atcConfigVersion?: Output<number>;
  readonly atcURL?: Output<string>;
  readonly impdMCPConfigVersion?: Output<number>;
  readonly impdMCPURL?: Output<string>;
  readonly filesURL?: Output<string>;
  readonly pepysURL?: Output<string>;
  readonly pepysAPIURL?: Output<string>;
  readonly boxxyDoorURL?: Output<string>;

  // the payload URL that stickybeak's GitHub App posts to
  readonly stickybeakWebhookURL?: Output<string>;

  // the payload URL each opted-in repository's webhook posts to
  readonly previewWebhookURL: Output<string>;
}

export function createTunnelRoutes(inputs: TunnelRoutesInputs): TunnelRoutesOutputs {
  const specs = buildTunnelRouteSpecs(inputs.tunnelID, inputs);

  const atc =
    specs.atc === undefined
      ? undefined
      : {
          config: new ZeroTrustTunnelCloudflaredConfig('atc', {
            accountId: inputs.accountID,
            tunnelId: specs.atc.record.tunnelID,
            config: { ingresses: specs.atc.ingresses },
          }),
          record: createRecord('atc', inputs.zoneID, specs.atc.record),
        };

  const impdMCP =
    specs.impdMCP === undefined
      ? undefined
      : {
          config: new ZeroTrustTunnelCloudflaredConfig('impz', {
            accountId: inputs.accountID,
            tunnelId: specs.impdMCP.record.tunnelID,
            config: { ingresses: specs.impdMCP.ingresses },
          }),
          record: createRecord('impz', inputs.zoneID, specs.impdMCP.record),
        };

  // after the gateway's CNAME, so a hostname the shared tunnel drops already points elsewhere; a
  // failed CNAME update stops the apply before the shared tunnel drops the gateway's rules
  const config = new ZeroTrustTunnelCloudflaredConfig(
    'edge',
    {
      accountId: inputs.accountID,
      tunnelId: inputs.tunnelID,
      config: { ingresses: specs.sharedIngresses },
    },
    { dependsOn: atc === undefined ? [] : [atc.record] },
  );

  const previewWebhook = createRecord('preview-webhook', inputs.zoneID, specs.previewWebhookRecord);

  const files =
    specs.filesRecord === undefined
      ? undefined
      : createRecord('files', inputs.zoneID, specs.filesRecord);

  const pepys =
    specs.pepysRecord === undefined
      ? undefined
      : createRecord('pepys-webhook', inputs.zoneID, specs.pepysRecord);

  const pepysAPI =
    specs.pepysAPIRecord === undefined
      ? undefined
      : createRecord('pepys-api', inputs.zoneID, specs.pepysAPIRecord);

  const boxxyDoor =
    specs.boxxyDoorRecord === undefined
      ? undefined
      : createRecord('boxxy-door', inputs.zoneID, specs.boxxyDoorRecord);

  const stickybeakWebhook =
    specs.stickybeakWebhookRecord === undefined
      ? undefined
      : createRecord('stickybeak-webhook', inputs.zoneID, specs.stickybeakWebhookRecord);

  return {
    configVersion: config.version,
    ...(atc === undefined
      ? {}
      : { atcConfigVersion: atc.config.version, atcURL: toURL(atc.record) }),
    ...(impdMCP === undefined
      ? {}
      : { impdMCPConfigVersion: impdMCP.config.version, impdMCPURL: toURL(impdMCP.record) }),
    ...(files === undefined ? {} : { filesURL: toURL(files) }),
    ...(pepys === undefined ? {} : { pepysURL: toURL(pepys) }),
    ...(pepysAPI === undefined ? {} : { pepysAPIURL: toURL(pepysAPI) }),
    ...(boxxyDoor === undefined ? {} : { boxxyDoorURL: toURL(boxxyDoor) }),
    ...(stickybeakWebhook === undefined
      ? {}
      : { stickybeakWebhookURL: toURL(stickybeakWebhook).apply((url) => `${url}/webhook`) }),
    previewWebhookURL: toURL(previewWebhook).apply((url) => `${url}/webhook`),
  };
}

function createRecord(name: string, zoneID: Output<string>, spec: TunnelRecordSpec): DnsRecord {
  return new DnsRecord(name, {
    zoneId: zoneID,
    name: spec.hostname,
    type: 'CNAME',
    content: spec.tunnelID.apply((id) => `${id}.cfargotunnel.com`),
    proxied: true,
    ttl: 1,
  });
}

function toURL(record: DnsRecord): Output<string> {
  return record.name.apply((name) => `https://${name}`);
}
