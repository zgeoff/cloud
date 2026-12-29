import { NIXIE_PORT, createNixie as createNixieComponent } from '@heynixie/pulumi-k8s';
import { Command } from '@pulumi/command/local';
import type { Provider } from '@pulumi/kubernetes';
import { Secret, ServiceAccount } from '@pulumi/kubernetes/core/v1';
import { Role, RoleBinding } from '@pulumi/kubernetes/rbac/v1';
import type { Resource, ResourceTransform } from '@pulumi/pulumi';
import { Output, all } from '@pulumi/pulumi';
import { z } from 'zod';
import type { NixieInputs } from '../inputs/index.ts';
import { createEgressAllow } from '../shared/create-egress-allow.ts';
import { createNamespace } from '../shared/create-namespace.ts';
import { egressAllows } from '../shared/egress-allows.ts';
import { buildNixieSandboxImagesCommandArgs } from './build-nixie-sandbox-images-command-args.ts';
import { buildNixieSandboxImagesPayload } from './build-nixie-sandbox-images-payload.ts';
import { buildNixieV2Args } from './build-nixie-v2-args.ts';
import { buildNixieVerifyAccessArgs } from './build-nixie-verify-access-args.ts';
import { nixieServicePortName } from './constants.ts';
import { createGHCRPullSecret } from './create-ghcr-pull-secret.ts';
import type { NixieIngressOutputs } from './create-nixie-ingress.ts';
import { createNixieIngress } from './create-nixie-ingress.ts';
import { createNixieStoreBackupJob } from './create-nixie-store-backup-job.ts';
import { createNixieV2Target } from './create-nixie-v2-target.ts';
import { makeNixieOwnerTransform } from './make-nixie-owner-transform.ts';
import { replaceNixieResources } from './replace-nixie-resources.ts';

interface NixieClusterShape {
  readonly modelGuest: Resource;
  readonly zoneID: Output<string>;
  readonly kubeconfig: Output<string>;
  readonly routesNamespaces: readonly string[];
}

export function createNixie(
  cluster: Provider,
  inputs: NixieInputs,
  shape: NixieClusterShape,
): NixieIngressOutputs {
  const namespace = createNamespace('nixie', cluster).metadata.name;
  const args = buildNixieV2Args(cluster, namespace, inputs);
  const config = inputs.config;

  createEgressAllow(egressAllows.nixie, namespace, { provider: cluster });
  createVerifyAccess(cluster, namespace);

  const egress = createEgressAllow(egressAllows.nixieSandboxImages, namespace, {
    provider: cluster,
  });

  // The kit waits for this Job, so the Job has its own copy of only the impd token.
  const token = new Secret(
    'nixie-sandbox-images-secrets',
    { metadata: { namespace }, stringData: { 'impd-token': inputs.secrets.impdToken } },
    { provider: cluster },
  );

  const payload = all([token.metadata.name, args.claimName]).apply(([name]) =>
    JSON.stringify(
      buildNixieSandboxImagesPayload({
        image: config.image,
        secret: name,
        images: {
          model: config.modelGuestImage,
          code: config.codeImage,
          computer: config.computerImage,
          draw: config.drawImage,
        },
      }),
    ),
  );

  const sandboxImages = new Command(
    'nixie-sandbox-images',
    buildNixieSandboxImagesCommandArgs({ payload, kubeconfig: shape.kubeconfig }),
    { dependsOn: [token, egress, shape.modelGuest] },
  );

  const pull = createGHCRPullSecret(cluster, {
    resourceName: 'nixie-ghcr-pull',
    namespace,
    credential: inputs.backup.pullCredential,
  });

  const nixie = createNixieComponent(
    'nixie',
    { ...args, dependsOn: [sandboxImages] },
    {
      provider: cluster,
      transforms: [makeBackupTransform(pull), replaceNixieResources],
      transformations: [makeNixieOwnerTransform(inputs.secrets.ownerName)],
    },
  );

  createNixieStoreBackupJob(cluster, {
    namespace,
    nixieImage: config.image,
    claim: args.claimName,
    backup: inputs.storeBackup,
    dependsOn: [nixie.statefulSet, pull],
  });

  createNixieV2Target(cluster, namespace, nixie.component);

  const backend = { service: nixie.service.metadata.name, port: NIXIE_PORT };

  return createNixieIngress(cluster, {
    namespace,
    hostname: config.hostname,
    dnsToken: inputs.secrets.dnsToken,
    zoneID: shape.zoneID,
    api: backend,
    web: backend,
    routesNamespaces: shape.routesNamespaces,
  });
}

function createVerifyAccess(cluster: Provider, namespace: Output<string>): RoleBinding {
  const access = buildNixieVerifyAccessArgs({
    namespace,
    statefulSet: 'nixie',
    service: 'nixie',
    servicePort: nixieServicePortName,
  });

  const serviceAccount = new ServiceAccount('nixie-verify', access.serviceAccount, {
    provider: cluster,
  });

  const role = new Role('nixie-verify', access.role, { provider: cluster });

  return new RoleBinding('nixie-verify', access.roleBinding, {
    provider: cluster,
    dependsOn: [serviceAccount, role],
  });
}

// returned opts replace the child's whole, so the CronJob keeps its provider and the kit's waits
function makeBackupTransform(pull: Secret): ResourceTransform {
  return (args) => {
    if (args.type !== 'kubernetes:batch/v1:CronJob' || args.name !== 'nixie-backup') {
      return { props: args.props, opts: args.opts };
    }

    const waits = args.opts.dependsOn ?? [];

    // the kit always passes a list, and an Output or a Promise of one cannot be added to here
    if (!Array.isArray(waits)) {
      throw new TypeError('the kit gave the nixie-backup CronJob a dependsOn that is not a list');
    }

    const spec: unknown = args.props['spec'];

    return {
      props: {
        ...args.props,
        spec: Output.isInstance(spec) ? spec.apply(buildBackupSpec) : buildBackupSpec(spec),
      },
      opts: { ...args.opts, dependsOn: [...waits, pull] },
    };
  };
}

// The kit's 512Mi limit kills the uploader. Copy only the path to the backup container's limit.
function buildBackupSpec(value: unknown) {
  const fields = z.record(z.string(), z.unknown());
  const spec = fields.parse(value);
  let pod = spec;

  for (const key of ['jobTemplate', 'spec', 'template', 'spec']) {
    const child = fields.parse(pod[key]);

    pod[key] = child;
    pod = child;
  }

  const containers = z.array(fields).parse(pod['containers']);

  for (const container of containers) {
    if (container['name'] === 'backup') {
      const resources = fields.parse(container['resources']);
      const limits = fields.parse(resources['limits']);

      container['resources'] = { ...resources, limits: { ...limits, memory: '2Gi' } };
    }
  }

  pod['containers'] = containers;

  return spec;
}
