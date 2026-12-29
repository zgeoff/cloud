import type { Provider } from '@pulumi/kubernetes';
import type { Output, Resource } from '@pulumi/pulumi';
import type {
  ATCGatewayInputs,
  BoxxyInputs,
  FilesInputs,
  NixieInputs,
  PepysInputs,
  StickybeakInputs,
} from '../inputs/index.ts';
import { createK3sNamespaceEgressDenies } from '../shared/create-k3s-namespace-egress-denies.ts';
import { createK3sNamespacePatches } from '../shared/create-k3s-namespace-patches.ts';
import { pepysWorkloads } from '../shared/pepys-workloads.ts';
import type { ATCGatewayRoute } from './build-atc-gateway-route-outputs.ts';
import { buildATCGatewayRouteOutputs } from './build-atc-gateway-route-outputs.ts';
import { buildNixieRoutesNamespaces } from './build-nixie-routes-namespaces.ts';
import { buildPepysForwarderIngress } from './build-pepys-forwarder-ingress.ts';
import { buildPepysTailnetIngressSpec } from './build-pepys-tailnet-ingress-spec.ts';
import { createATCGateway } from './create-atc-gateway.ts';
import { createBoxxy } from './create-boxxy.ts';
import type { BoxxyDoorRoute } from './create-boxxy.ts';
import type { FilesRoute } from './create-files.ts';
import { createFiles } from './create-files.ts';
import { createNixie } from './create-nixie.ts';
import type { OnePasswordConnectInputs } from './create-one-password-connect.ts';
import { createOnePasswordConnect } from './create-one-password-connect.ts';
import { createPepysTailnetRoute } from './create-pepys-tailnet-route.ts';
import type { PepysAPIRoute, PepysRoute } from './create-pepys.ts';
import { createPepys } from './create-pepys.ts';
import { createStickybeak } from './create-stickybeak.ts';
import { nixieReadinessURL } from './nixie-readiness-url.ts';
import type { BoxxyImpd } from './require-boxxy-impd.ts';
import { requireBoxxyImpd } from './require-boxxy-impd.ts';
import { requireImpdTrustDocument } from './require-impd-trust-document.ts';
import type { StickybeakImpd } from './require-stickybeak-impd.ts';
import { requireStickybeakImpd } from './require-stickybeak-impd.ts';

export { createClusterProvider } from './create-cluster-provider.ts';
export { nixieReadinessURL } from './nixie-readiness-url.ts';

interface ClusterInputs {
  // where the hq alert feed in boxxy's server reads Grafana, and its Viewer token
  readonly alertFeed?: { readonly grafanaURL: string; readonly grafanaToken: Output<string> };

  // set only after the owner approves the deploy, with the token of the atc tunnel that the
  // gateway pod's cloudflared sidecar runs
  readonly atcGateway?: { readonly inputs: ATCGatewayInputs; readonly tunnelToken: Output<string> };

  readonly onePasswordConnect: OnePasswordConnectInputs;

  // set only after the owner approves the deploy
  readonly nixie?: NixieInputs;
  readonly nixieModelGuest?: Resource;

  // set only after the owner approves the deploy
  readonly files?: FilesInputs;

  // set only after the owner approves the deploy
  readonly pepys?: PepysInputs;
  readonly boxxy?: BoxxyInputs;
  readonly stickybeak?: StickybeakInputs;

  // the image and token for previews: required while stickybeak deploys
  readonly stickybeakImpd?: StickybeakImpd;
  readonly boxxyImpd?: BoxxyImpd;

  // impd's identity trust document, which pepys and boxxy trust: required while either deploys
  readonly impdTrustDocument?: Output<string>;

  // geoff.cloud's zone, for nixie's DNS record
  readonly zoneID: Output<string>;

  // k3s's admin kubeconfig, which starts the Job that adds nixie's sandbox images before it rolls
  readonly kubeconfig: Output<string>;
}

interface ClusterOutputs {
  readonly atcGatewayServiceURL?: Output<string>;
  readonly atcGatewayRoute?: ATCGatewayRoute;
  readonly onePasswordConnectServiceURL: Output<string>;
  readonly nixieURL?: Output<string>;

  // the in-cluster URL of nixie's readiness report, for the probe of its advisory parts
  readonly nixieReadinessURL?: string;
  readonly filesRoute?: FilesRoute;
  readonly pepysRoute?: PepysRoute;
  readonly pepysAPIRoute?: PepysAPIRoute;

  // the API's every path on the host's tailnet address, through nixie's Traefik
  readonly pepysTailnetURL?: Output<string>;

  // ingest's /forwarded/v1/logs alone on the host's tailnet address, through nixie's Traefik
  readonly pepysForwarderURL?: Output<string>;

  // the boxxy server's /rpc on the host's tailnet address, through nixie's Traefik
  readonly boxxyTailnetURL?: Output<string>;

  // the boxxy server's public door, set while stack config "boxxy.publicDoor" is set
  readonly boxxyDoorRoute?: BoxxyDoorRoute;

  // stickybeak's API and preview links on the host's tailnet address, through nixie's Traefik
  readonly stickybeakTailnetURL?: Output<string>;

  // the in-cluster URL of stickybeak's webhook listener, for the shared tunnel's rule
  readonly stickybeakWebhookServiceURL?: Output<string>;
}

export function createCluster(cluster: Provider, inputs: ClusterInputs): ClusterOutputs {
  // before every other check, so a stack with impd off names impd first
  const pepysTrust =
    inputs.pepys === undefined
      ? undefined
      : requireImpdTrustDocument('pepys', inputs.impdTrustDocument);

  const boxxyTrust =
    inputs.boxxy === undefined
      ? undefined
      : requireImpdTrustDocument('boxxy', inputs.impdTrustDocument);

  const boxxyImpd = inputs.boxxy === undefined ? undefined : requireBoxxyImpd(inputs.boxxyImpd);

  const stickybeakImpd =
    inputs.stickybeak === undefined ? undefined : requireStickybeakImpd(inputs.stickybeakImpd);

  createK3sNamespacePatches(cluster);
  createK3sNamespaceEgressDenies(cluster);

  const gateway =
    inputs.atcGateway === undefined
      ? undefined
      : createATCGateway(cluster, inputs.atcGateway.inputs, inputs.atcGateway.tunnelToken);

  const connect = createOnePasswordConnect(cluster, inputs.onePasswordConnect);
  const pepysTailnetHostnames = requireNixieRoutes(inputs);
  const pepysTailnetHostname = pepysTailnetHostnames.api;
  const pepysForwarderHostname = pepysTailnetHostnames.forwarder;

  const nixie =
    inputs.nixie === undefined
      ? undefined
      : createNixie(cluster, inputs.nixie, {
          modelGuest: requireNixieModelGuest(inputs.nixieModelGuest),
          zoneID: inputs.zoneID,
          kubeconfig: inputs.kubeconfig,
          routesNamespaces: buildNixieRoutesNamespaces({
            pepys: pepysTailnetHostname !== undefined || pepysForwarderHostname !== undefined,
            boxxy: inputs.boxxy !== undefined,
            stickybeak: inputs.stickybeak !== undefined,
          }),
        });

  const files = inputs.files === undefined ? undefined : createFiles(cluster, inputs.files);

  const pepys =
    inputs.pepys === undefined || pepysTrust === undefined
      ? undefined
      : createPepys(cluster, inputs.pepys, pepysTrust);

  const pepysTailnetURL =
    pepys === undefined || nixie === undefined || pepysTailnetHostname === undefined
      ? undefined
      : createPepysTailnetRoute(cluster, {
          name: 'pepys-api-tailnet',
          hostname: pepysTailnetHostname,
          namespace: pepys.namespace,
          routes: nixie.tailnetRoutes,
          buildIngress: (tlsSecret) => ({
            spec: buildPepysTailnetIngressSpec({
              hostname: pepysTailnetHostname,
              ingressClass: nixie.tailnetRoutes.ingressClass,
              tlsSecret,
              service: pepys.apiService,
              port: pepysWorkloads.host.apiPort,
            }),
          }),
        });

  const pepysForwarderURL =
    pepys === undefined || nixie === undefined || pepysForwarderHostname === undefined
      ? undefined
      : createPepysTailnetRoute(cluster, {
          name: 'pepys-forwarder-tailnet',
          hostname: pepysForwarderHostname,
          namespace: pepys.namespace,
          routes: nixie.tailnetRoutes,
          buildIngress: (tlsSecret) =>
            buildPepysForwarderIngress({
              hostname: pepysForwarderHostname,
              ingressClass: nixie.tailnetRoutes.ingressClass,
              tlsSecret,
              service: pepys.ingestService,
              port: pepysWorkloads.ingest.port,
            }),
        });

  const release = /:(?<version>\d+\.\d+\.\d+)-[\da-f]+@/u.exec(inputs.pepys?.config.image ?? '')
    ?.groups?.['version'];

  const receiver =
    release !== undefined && Bun.semver.satisfies(release, '>=0.5.0') ? pepys?.ingest : undefined;

  const boxxy =
    inputs.boxxy === undefined ||
    nixie === undefined ||
    boxxyTrust === undefined ||
    boxxyImpd === undefined
      ? undefined
      : createBoxxy(cluster, inputs.boxxy, nixie.tailnetRoutes, {
          ingest: receiver,
          impdTrustDocument: boxxyTrust,
          impdToken: boxxyImpd.token,
        });

  const stickybeak =
    inputs.stickybeak === undefined || nixie === undefined || stickybeakImpd === undefined
      ? undefined
      : createStickybeak(cluster, inputs.stickybeak, nixie.tailnetRoutes, stickybeakImpd);

  return {
    onePasswordConnectServiceURL: connect.serviceURL,
    ...(files === undefined ? {} : { filesRoute: files.route }),
    ...(pepys?.route === undefined ? {} : { pepysRoute: pepys.route }),
    ...(pepys?.apiRoute === undefined ? {} : { pepysAPIRoute: pepys.apiRoute }),
    ...(pepysTailnetURL === undefined ? {} : { pepysTailnetURL }),
    ...(pepysForwarderURL === undefined ? {} : { pepysForwarderURL }),
    ...(boxxy === undefined ? {} : { boxxyTailnetURL: boxxy.tailnetURL }),
    ...(boxxy?.doorRoute === undefined ? {} : { boxxyDoorRoute: boxxy.doorRoute }),
    ...(stickybeak === undefined
      ? {}
      : {
          stickybeakTailnetURL: stickybeak.tailnetURL,
          stickybeakWebhookServiceURL: stickybeak.webhookServiceURL,
        }),
    ...(nixie === undefined ? {} : { nixieURL: nixie.url, nixieReadinessURL }),
    ...(gateway === undefined ? {} : buildATCGatewayRouteOutputs(gateway)),
  };
}

interface PepysTailnetHostnames {
  readonly api: string | undefined;
  readonly forwarder: string | undefined;
}

// pepys's, boxxy's and stickybeak's tailnet routes go through nixie's Traefik, which alone holds the
// host's tailnet 443
function requireNixieRoutes(inputs: ClusterInputs): PepysTailnetHostnames {
  const hostnames = {
    api: inputs.pepys?.config.tailnetHostname,
    forwarder: inputs.pepys?.config.forwarder?.hostname,
  };

  const keys = [
    ['pepys.tailnetHostname', hostnames.api],
    ['pepys.forwarder', hostnames.forwarder],
    ['boxxy.tailnetHostname', inputs.boxxy?.config.tailnetHostname],
    ['stickybeak.hostname', inputs.stickybeak?.config.hostname],
  ] as const;

  for (const [key, hostname] of keys) {
    if (hostname !== undefined && inputs.nixie === undefined) {
      throw new Error(
        `stack config "${key}" needs stack config "nixie": the route goes through nixie's Traefik`,
      );
    }
  }

  return hostnames;
}

function requireNixieModelGuest(image: Resource | undefined): Resource {
  if (image === undefined) {
    throw new Error('nixie needs impd to stage its model guest');
  }

  return image;
}
