import type { Output } from '@pulumi/pulumi';
import { buildATCTunnelIngresses } from './build-atc-tunnel-ingresses.ts';
import { buildBoxxyDoorRoutes } from './build-boxxy-door-routes.ts';
import { buildImpdMCPIngresses } from './build-impd-mcp-ingresses.ts';
import { buildPepysAPIRoutes } from './build-pepys-api-routes.ts';
import { buildPreviewWebhookRoute } from './build-preview-webhook-route.ts';
import { buildStickybeakWebhookRoute } from './build-stickybeak-webhook-route.ts';
import { buildTunnelIngresses } from './build-tunnel-ingresses.ts';
import type { OriginAccess, TunnelIngress, TunnelRoute } from './build-tunnel-ingresses.ts';

// a hostname on a tunnel of its own, whose connector is a sidecar in the workload's pod
export interface GatewayIngress {
  readonly hostname: string;
  readonly access: OriginAccess;
  readonly tunnelID: Output<string>;
}

// a hostname on a tunnel of its own, whose connector runs on the host
export interface ImpdMCPIngress {
  readonly hostname: string;
  readonly tunnelID: Output<string>;
}

// a route whose browser paths pass cloudflared's Access check
export interface SignInIngress {
  readonly route: TunnelRoute;
  readonly access: OriginAccess;
}

export interface TunnelRecordSpec {
  readonly hostname: string;
  readonly tunnelID: Output<string>;
}

interface SidecarTunnelSpec {
  readonly ingresses: TunnelIngress[];
  readonly record: TunnelRecordSpec;
}

export interface TunnelRouteSpecs {
  readonly sharedIngresses: TunnelIngress[];
  readonly previewWebhookRecord: TunnelRecordSpec;
  readonly filesRecord?: TunnelRecordSpec;
  readonly pepysRecord?: TunnelRecordSpec;
  readonly pepysAPIRecord?: TunnelRecordSpec;
  readonly boxxyDoorRecord?: TunnelRecordSpec;
  readonly stickybeakWebhookRecord?: TunnelRecordSpec;
  readonly atc?: SidecarTunnelSpec;
  readonly impdMCP?: SidecarTunnelSpec;
}

// each route is unset while its service does not run
interface ServiceRoutes {
  readonly gateway?: GatewayIngress | undefined;
  readonly files?: TunnelRoute | undefined;
  readonly pepys?: TunnelRoute | undefined;
  readonly pepysAPI?: SignInIngress | undefined;
  readonly boxxyDoor?: SignInIngress | undefined;

  // the in-cluster URL of stickybeak's webhook listener
  readonly stickybeakWebhookServiceURL?: Output<string> | undefined;
  readonly impdMCP?: ImpdMCPIngress | undefined;
}

export function buildTunnelRouteSpecs(
  sharedTunnelID: Output<string>,
  routes: ServiceRoutes,
): TunnelRouteSpecs {
  const gateway = routes.gateway;
  const files = routes.files;
  const pepys = routes.pepys;
  const pepysAPI = routes.pepysAPI;
  const boxxyDoor = routes.boxxyDoor;
  const impdMCP = routes.impdMCP;
  const previewWebhookRoute = buildPreviewWebhookRoute();

  const stickybeakWebhook =
    routes.stickybeakWebhookServiceURL === undefined
      ? undefined
      : buildStickybeakWebhookRoute(routes.stickybeakWebhookServiceURL);

  return {
    sharedIngresses: buildTunnelIngresses([
      previewWebhookRoute,
      ...(files === undefined ? [] : [files]),
      ...(pepys === undefined ? [] : [pepys]),
      ...(pepysAPI === undefined ? [] : buildPepysAPIRoutes(pepysAPI.route, pepysAPI.access)),
      ...(boxxyDoor === undefined ? [] : buildBoxxyDoorRoutes(boxxyDoor.route, boxxyDoor.access)),
      ...(stickybeakWebhook === undefined ? [] : [stickybeakWebhook]),
    ]),
    previewWebhookRecord: { hostname: previewWebhookRoute.hostname, tunnelID: sharedTunnelID },
    ...(files === undefined
      ? {}
      : { filesRecord: { hostname: files.hostname, tunnelID: sharedTunnelID } }),
    ...(pepys === undefined
      ? {}
      : { pepysRecord: { hostname: pepys.hostname, tunnelID: sharedTunnelID } }),
    ...(pepysAPI === undefined
      ? {}
      : { pepysAPIRecord: { hostname: pepysAPI.route.hostname, tunnelID: sharedTunnelID } }),
    ...(boxxyDoor === undefined
      ? {}
      : { boxxyDoorRecord: { hostname: boxxyDoor.route.hostname, tunnelID: sharedTunnelID } }),
    ...(stickybeakWebhook === undefined
      ? {}
      : {
          stickybeakWebhookRecord: {
            hostname: stickybeakWebhook.hostname,
            tunnelID: sharedTunnelID,
          },
        }),
    ...(gateway === undefined
      ? {}
      : {
          atc: {
            ingresses: buildATCTunnelIngresses(gateway.hostname, gateway.access),
            record: { hostname: gateway.hostname, tunnelID: gateway.tunnelID },
          },
        }),
    ...(impdMCP === undefined
      ? {}
      : {
          impdMCP: {
            ingresses: buildImpdMCPIngresses(impdMCP.hostname),
            record: { hostname: impdMCP.hostname, tunnelID: impdMCP.tunnelID },
          },
        }),
  };
}
