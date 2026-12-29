import type { Provider } from '@pulumi/kubernetes';
import type { Deployment } from '@pulumi/kubernetes/apps/v1';
import { StatefulSet } from '@pulumi/kubernetes/apps/v1';
import { Secret, Service } from '@pulumi/kubernetes/core/v1';
import { NetworkPolicy } from '@pulumi/kubernetes/networking/v1';
import type { Output } from '@pulumi/pulumi';
import { RandomPassword } from '@pulumi/random';
import type { BoxxyInputs } from '../inputs/index.ts';
import { boxxyNames } from '../shared/boxxy-names.ts';
import { createEgressAllow } from '../shared/create-egress-allow.ts';
import { createNamespace } from '../shared/create-namespace.ts';
import { egressAllows } from '../shared/egress-allows.ts';
import type { BoxxyAlertFeedGrafana } from '../shared/types.ts';
import { buildBoxxyDoorServiceSpec } from './build-boxxy-door-service-spec.ts';
import { buildBoxxyEnv } from './build-boxxy-env.ts';
import { buildBoxxyImpServiceSpec } from './build-boxxy-imp-service-spec.ts';
import { buildBoxxyNetworkPolicySpec } from './build-boxxy-network-policy-spec.ts';
import { buildBoxxyServiceSpec } from './build-boxxy-service-spec.ts';
import { boxxyDoorPort, boxxyPort, buildBoxxySpec } from './build-boxxy-spec.ts';
import { ghcrPullSecretName } from './build-ghcr-pull-secret-args.ts';
import { buildPepysTailnetIngressSpec } from './build-pepys-tailnet-ingress-spec.ts';
import { createBoxxyBackupJob } from './create-boxxy-backup-job.ts';
import { createGHCRPullSecret } from './create-ghcr-pull-secret.ts';
import type { NixieTailnetRoutes } from './create-nixie-ingress.ts';
import { createPepysTailnetRoute } from './create-pepys-tailnet-route.ts';

// the door's /mcp and OAuth paths, which the shared tunnel carries with Access on the browser paths
export interface BoxxyDoorRoute {
  readonly hostname: string;

  // resolves once the StatefulSet has rolled out, so the tunnel's rules wait for a pod that runs
  // the door
  readonly service: Output<string>;
}

const boxxyDoorServiceName = 'boxxy-door';
const boxxyDoorServiceURL = `http://${boxxyDoorServiceName}.boxxy.svc.cluster.local:${boxxyDoorPort}`;

interface BoxxyOutputs {
  // the server's /rpc on its tailnet name
  readonly tailnetURL: Output<string>;

  // unset while stack config "boxxy.publicDoor" is unset
  readonly doorRoute?: BoxxyDoorRoute;
}

// what the server reaches beside the cluster's routes
interface BoxxyPeers {
  // pepys ingest, the sink's receiver; undefined turns the sink off
  readonly ingest: Deployment | undefined;

  // impd's identity trust document, which the imp door pins
  readonly impdTrustDocument: Output<string>;

  // the impd token that the server runs its review imps with
  readonly impdToken: Output<string>;

  readonly alertFeedGrafana: BoxxyAlertFeedGrafana | undefined;
}

export function createBoxxy(
  cluster: Provider,
  inputs: BoxxyInputs,
  routes: NixieTailnetRoutes,
  peers: BoxxyPeers,
): BoxxyOutputs {
  const ingest = peers.ingest;
  const ns = createNamespace(boxxyNames.namespace, cluster);
  const namespace = ns.metadata.name;
  const publicDoor = inputs.config.publicDoor;
  const egress = createEgressAllow(egressAllows.boxxy, namespace, { provider: cluster });

  const pull = createGHCRPullSecret(cluster, {
    resourceName: 'boxxy-ghcr-pull',
    namespace,
    credential: inputs.pullCredential,
  });

  const alertFeed =
    peers.alertFeedGrafana === undefined
      ? undefined
      : {
          grafana: peers.alertFeedGrafana,
          boxxyToken: new RandomPassword('boxxy-alert-feed', { length: 32, special: false }).result,
        };

  // Pulumi names the Secret and replaces it when its data changes, so a new token rolls the pod,
  // which reads each secret once at start
  const env = new Secret(
    'boxxy-env',
    {
      metadata: { namespace },
      stringData: buildBoxxyEnv(inputs, ingest !== undefined, peers.impdToken, alertFeed),
    },
    { provider: cluster },
  );

  // Pulumi skips its wait for ready pods: the StatefulSet updates after the Service it names, so
  // that wait would hold back the rollout that brings them
  const service = new Service(
    'boxxy',
    {
      metadata: { name: 'boxxy', namespace, annotations: { 'pulumi.com/skipAwait': 'true' } },
      spec: buildBoxxyServiceSpec(),
    },
    { provider: cluster },
  );

  // the door's own Service: the shared tunnel's connector reaches it by name
  const doorService =
    publicDoor === undefined
      ? undefined
      : new Service(
          'boxxy-door',
          {
            metadata: {
              name: boxxyDoorServiceName,
              namespace,
              annotations: { 'pulumi.com/skipAwait': 'true' },
            },
            spec: buildBoxxyDoorServiceSpec(),
          },
          { provider: cluster },
        );

  // the imps' route: the host's imp relay dials this Service's pinned ClusterIP
  const impService = new Service(
    'boxxy-imp',
    {
      metadata: { name: 'boxxy-imp', namespace, annotations: { 'pulumi.com/skipAwait': 'true' } },
      spec: buildBoxxyImpServiceSpec(),
    },
    { provider: cluster },
  );

  // A refused sink stops until restart. Wait for the new receiver before switching the sender.
  const ingress = new NetworkPolicy(
    'boxxy-server',
    {
      metadata: { name: 'boxxy-server', namespace },
      spec: buildBoxxyNetworkPolicySpec(publicDoor !== undefined),
    },
    { provider: cluster },
  );

  const statefulSet = new StatefulSet(
    'boxxy',
    {
      metadata: { name: boxxyNames.statefulSet, namespace },
      spec: buildBoxxySpec({
        image: inputs.config.image,
        serviceName: service.metadata.name,
        envSecret: env.metadata.name,
        pullSecret: ghcrPullSecretName,
        hasPublicDoor: publicDoor !== undefined,

        // impd's one trust document, as the list the imp door pins
        impIssuers: peers.impdTrustDocument.apply((document) => `[${document}]`),
        impCallers: JSON.stringify(inputs.config.impCallers),
      }),
    },
    {
      provider: cluster,
      dependsOn: [
        pull,
        egress,
        ingress,
        impService,
        ...(ingest === undefined ? [] : [ingest]),
        ...(doorService === undefined ? [] : [doorService]),
      ],
    },
  );

  if (inputs.backup !== undefined) {
    createBoxxyBackupJob(cluster, { namespace, statefulSet, backup: inputs.backup });
  }

  // the route's Ingress takes the same shape as the pepys API's: every path to the one Service
  const tailnetURL = createPepysTailnetRoute(cluster, {
    name: 'boxxy-tailnet',
    hostname: inputs.config.tailnetHostname,
    namespace,
    routes,
    buildIngress: (tlsSecret) => ({
      spec: buildPepysTailnetIngressSpec({
        hostname: inputs.config.tailnetHostname,
        ingressClass: routes.ingressClass,
        tlsSecret,
        service: service.metadata.name,
        port: boxxyPort,
      }),
    }),
  });

  return {
    tailnetURL,
    ...(publicDoor === undefined
      ? {}
      : {
          doorRoute: {
            hostname: publicDoor.hostname,
            service: statefulSet.metadata.name.apply(() => boxxyDoorServiceURL),
          },
        }),
  };
}
