import type { Provider } from '@pulumi/kubernetes';
import { StatefulSet } from '@pulumi/kubernetes/apps/v1';
import { Secret, Service } from '@pulumi/kubernetes/core/v1';
import { NetworkPolicy } from '@pulumi/kubernetes/networking/v1';
import type { Output } from '@pulumi/pulumi';
import { all } from '@pulumi/pulumi';
import type { StickybeakInputs } from '../inputs/index.ts';
import { createEgressAllow } from '../shared/create-egress-allow.ts';
import { createNamespace } from '../shared/create-namespace.ts';
import { egressAllows } from '../shared/egress-allows.ts';
import { stickybeakNames } from '../shared/stickybeak-names.ts';
import { buildPepysTailnetIngressSpec } from './build-pepys-tailnet-ingress-spec.ts';
import { buildStickybeakConfig, stickybeakFiles } from './build-stickybeak-config.ts';
import { buildStickybeakNetworkPolicySpec } from './build-stickybeak-network-policy-spec.ts';
import { buildStickybeakServiceSpec } from './build-stickybeak-service-spec.ts';
import { buildStickybeakSpec } from './build-stickybeak-spec.ts';
import { buildStickybeakWebhookServiceSpec } from './build-stickybeak-webhook-service-spec.ts';
import type { NixieTailnetRoutes } from './create-nixie-ingress.ts';
import { createPepysTailnetRoute } from './create-pepys-tailnet-route.ts';
import type { StickybeakImpd } from './require-stickybeak-impd.ts';

const webhookServiceURL = `http://${stickybeakNames.webhookService}.${stickybeakNames.namespace}.svc.cluster.local:${stickybeakNames.webhookPort}`;

interface StickybeakOutputs {
  // the API and the preview links on their tailnet name
  readonly tailnetURL: Output<string>;

  // the webhook listener's in-cluster URL. It resolves once the StatefulSet has rolled out, so the
  // tunnel's rule waits for a pod that answers.
  readonly webhookServiceURL: Output<string>;
}

export function createStickybeak(
  cluster: Provider,
  inputs: StickybeakInputs,
  routes: NixieTailnetRoutes,
  impd: StickybeakImpd,
): StickybeakOutputs {
  const ns = createNamespace(stickybeakNames.namespace, cluster);
  const namespace = ns.metadata.name;
  const egress = createEgressAllow(egressAllows.stickybeak, namespace, { provider: cluster });
  const secrets = inputs.secrets;

  const config = all([
    secrets.githubApp.clientID,
    secrets.tokenHashes.owner,
    secrets.tokenHashes.agents,
  ]).apply(([appClientID, ownerTokenHash, agentsTokenHash]) =>
    buildStickybeakConfig({
      hostname: inputs.config.hostname,
      repos: inputs.config.repos,
      appClientID,
      ownerTokenHash,
      agentsTokenHash,
    }),
  );

  // Pulumi names the Secret and replaces it when its data changes, so a new value rolls the pod,
  // which reads each file once at start
  const configSecret = new Secret(
    'stickybeak-config',
    {
      metadata: { namespace },
      stringData: {
        [stickybeakFiles.config]: config,
        [stickybeakFiles.appKey]: secrets.githubApp.privateKey,
        [stickybeakFiles.webhookSecret]: secrets.githubApp.webhookSecret,
        [stickybeakFiles.impdToken]: impd.token,
      },
    },
    { provider: cluster },
  );

  // Pulumi skips its wait for ready pods: the StatefulSet updates after the Service it names, so
  // that wait would hold back the rollout that brings them
  const service = new Service(
    'stickybeak',
    {
      metadata: {
        name: stickybeakNames.service,
        namespace,
        annotations: { 'pulumi.com/skipAwait': 'true' },
      },
      spec: buildStickybeakServiceSpec(),
    },
    { provider: cluster },
  );

  const webhookService = new Service(
    'stickybeak-webhook',
    {
      metadata: {
        name: stickybeakNames.webhookService,
        namespace,
        annotations: { 'pulumi.com/skipAwait': 'true' },
      },
      spec: buildStickybeakWebhookServiceSpec(),
    },
    { provider: cluster },
  );

  const ingress = new NetworkPolicy(
    'stickybeak-server',
    {
      metadata: { name: 'stickybeak-server', namespace },
      spec: buildStickybeakNetworkPolicySpec(),
    },
    { provider: cluster },
  );

  // after the egress allow, because the server calls impd before it listens, and after the machine
  // image, because the first preview boots from it
  const statefulSet = new StatefulSet(
    'stickybeak',
    {
      metadata: { name: stickybeakNames.statefulSet, namespace },
      spec: buildStickybeakSpec({
        image: inputs.config.image,
        serviceName: service.metadata.name,
        configSecret: configSecret.metadata.name,
      }),
    },
    { provider: cluster, dependsOn: [egress, ingress, webhookService, impd.image] },
  );

  const tailnetURL = createPepysTailnetRoute(cluster, {
    name: 'stickybeak-tailnet',
    hostname: inputs.config.hostname,
    namespace,
    routes,
    buildIngress: (tlsSecret) => ({
      spec: buildPepysTailnetIngressSpec({
        hostname: inputs.config.hostname,
        ingressClass: routes.ingressClass,
        tlsSecret,
        service: service.metadata.name,
        port: stickybeakNames.apiPort,
      }),
    }),
  });

  return {
    tailnetURL,
    webhookServiceURL: statefulSet.metadata.name.apply(() => webhookServiceURL),
  };
}
