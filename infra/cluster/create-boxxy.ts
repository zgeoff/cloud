import type { Provider } from '@pulumi/kubernetes';
import type { Deployment } from '@pulumi/kubernetes/apps/v1';
import { StatefulSet } from '@pulumi/kubernetes/apps/v1';
import { Secret, Service } from '@pulumi/kubernetes/core/v1';
import { NetworkPolicy } from '@pulumi/kubernetes/networking/v1';
import type { Output } from '@pulumi/pulumi';
import type { BoxxyInputs } from '../inputs/index.ts';
import { createNamespace } from '../shared/create-namespace.ts';
import { buildBoxxyEnv } from './build-boxxy-env.ts';
import { buildBoxxyNetworkPolicySpec } from './build-boxxy-network-policy-spec.ts';
import { buildBoxxyServiceSpec } from './build-boxxy-service-spec.ts';
import { boxxyPort, buildBoxxySpec } from './build-boxxy-spec.ts';
import { ghcrPullSecretName } from './build-ghcr-pull-secret-args.ts';
import { buildPepysTailnetIngressSpec } from './build-pepys-tailnet-ingress-spec.ts';
import { createBoxxyBackupJob } from './create-boxxy-backup-job.ts';
import { createGHCRPullSecret } from './create-ghcr-pull-secret.ts';
import type { NixieTailnetRoutes } from './create-nixie-ingress.ts';
import { createPepysTailnetRoute } from './create-pepys-tailnet-route.ts';

interface BoxxyOutputs {
  // the server's /rpc on its tailnet name
  readonly tailnetURL: Output<string>;
}

export function createBoxxy(
  cluster: Provider,
  inputs: BoxxyInputs,
  routes: NixieTailnetRoutes,
  ingest: Deployment | undefined,
): BoxxyOutputs {
  const ns = createNamespace('boxxy', cluster);
  const namespace = ns.metadata.name;

  const pull = createGHCRPullSecret(cluster, {
    resourceName: 'boxxy-ghcr-pull',
    namespace,
    credential: inputs.pullCredential,
  });

  // Pulumi names the Secret and replaces it when its data changes, so a new token rolls the pod,
  // which reads each secret once at start
  const env = new Secret(
    'boxxy-env',
    { metadata: { namespace }, stringData: buildBoxxyEnv(inputs, ingest !== undefined) },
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

  // A refused sink stops until restart. Wait for the new receiver before switching the sender.
  const ingress = new NetworkPolicy(
    'boxxy-server',
    { metadata: { name: 'boxxy-server', namespace }, spec: buildBoxxyNetworkPolicySpec() },
    { provider: cluster },
  );

  const statefulSet = new StatefulSet(
    'boxxy',
    {
      metadata: { name: 'boxxy', namespace },
      spec: buildBoxxySpec({
        image: inputs.config.image,
        serviceName: service.metadata.name,
        envSecret: env.metadata.name,
        pullSecret: ghcrPullSecretName,
      }),
    },
    {
      provider: cluster,
      dependsOn: ingest === undefined ? [pull, ingress] : [pull, ingress, ingest],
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

  return { tailnetURL };
}
