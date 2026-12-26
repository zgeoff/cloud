import { readFileSync } from 'node:fs';
import {
  createNixie as createNixieComponent,
  nixieAPIPort,
  nixieWebPort,
} from '@heynixie/pulumi-k8s';
import { Command } from '@pulumi/command/local';
import type { Provider } from '@pulumi/kubernetes';
import { Secret, ServiceAccount } from '@pulumi/kubernetes/core/v1';
import type { NetworkPolicy } from '@pulumi/kubernetes/networking/v1';
import { Role, RoleBinding } from '@pulumi/kubernetes/rbac/v1';
import type { Output, Resource, ResourceTransform } from '@pulumi/pulumi';
import { secret } from '@pulumi/pulumi';
import { exposure, topology } from '@zgeoff/cloud-topology';
import type { NixieInputs } from '../inputs/index.ts';
import { buildNixieImpConfig } from '../shared/build-nixie-imp-config.ts';
import { buildNixieSpendStopConfig } from '../shared/build-nixie-spend-stop-config.ts';
import { createEgressAllow } from '../shared/create-egress-allow.ts';
import { createNamespace } from '../shared/create-namespace.ts';
import { egressAllows } from '../shared/egress-allows.ts';
import { renderNixieConfig } from '../shared/render-nixie-config.ts';
import { ghcrPullSecretName } from './build-ghcr-pull-secret-args.ts';
import { buildNixieBackupEnv } from './build-nixie-backup-env.ts';
import { buildNixieSandboxImagesCommandArgs } from './build-nixie-sandbox-images-command-args.ts';
import { buildNixieSandboxImagesPayload } from './build-nixie-sandbox-images-payload.ts';
import { buildNixieVerifyAccessArgs } from './build-nixie-verify-access-args.ts';
import { nixieAgeKeyKey, nixieSecretsFileKey, nixieServicePortName } from './constants.ts';
import { createGHCRPullSecret } from './create-ghcr-pull-secret.ts';
import type { NixieIngressOutputs } from './create-nixie-ingress.ts';
import { createNixieIngress } from './create-nixie-ingress.ts';
import { createNixieRestoreConfigMaps } from './create-nixie-restore-config-maps.ts';
import { createNixieV2Target } from './create-nixie-v2-target.ts';
import { makeNixieStopTransform } from './make-nixie-stop-transform.ts';

const deployDir = new URL('../../deploy/nixie/', import.meta.url);

interface NixieClusterShape {
  readonly zoneID: Output<string>;
  readonly kubeconfig: Output<string>;
  readonly routesNamespaces: readonly string[];
}

export function createNixie(
  cluster: Provider,
  inputs: NixieInputs,
  shape: NixieClusterShape,
  readDeploymentFile = (name: string) => readFileSync(new URL(name, deployDir), 'utf8'),
): NixieIngressOutputs & { readonly stopped?: Resource } {
  const ns = createNamespace('nixie', cluster);
  const namespace = ns.metadata.name;

  createEgressAllow(egressAllows.nixie, namespace, { provider: cluster });

  const config = renderNixieConfig(readDeploymentFile('config.yaml'), {
    imp: buildNixieImpConfig(topology),
    spendStop: buildNixieSpendStopConfig(topology, exposure),
  });

  const secretsFile = readDeploymentFile('secrets.sops.yaml');

  const sandboxImages = createSandboxImagesCommand({
    image: inputs.config.image,
    secrets: createSandboxImagesSecrets(cluster, namespace, {
      secretsFile,
      ageKey: inputs.secrets.ageHostKey,
    }),
    egressAllow: createEgressAllow(egressAllows.nixieSandboxImages, namespace, {
      provider: cluster,
    }),
    kubeconfig: shape.kubeconfig,
  });

  createVerifyAccess(cluster, namespace);

  // only the backup and restore Jobs pull with this Secret, so its failed write must not hold
  // nixie's roll; the kit's dependsOn holds every resource, so a transform holds only the CronJob
  const pull =
    inputs.backup === undefined
      ? undefined
      : createGHCRPullSecret(cluster, {
          resourceName: 'nixie-ghcr-pull',
          namespace,
          credential: inputs.backup.pullCredential,
        });

  // Pulumi deletes a replaced Secret in a later apply, even one whose image add failed again, when
  // it runs with --continue-on-error; nixie-0 then mounts a missing Secret. So every resource of
  // nixie waits for the image add, and the Job reads a copy of the Secret
  const nixie = createNixieComponent(
    'nixie',
    {
      namespace,
      image: inputs.config.image,
      config,
      secretsFile,
      ageKey: inputs.secrets.ageHostKey,
      definitions: {
        repository: 'zgeoff/nixie-definitions',
        ref: 'live',
        deployKey: inputs.secrets.definitionsDeployKey,
      },

      // volumeClaimTemplates is immutable, so this stays a literal that a change cannot reach
      storageClassName: 'local-path-retain',
      web: { image: inputs.config.webImage },
      dependsOn: [sandboxImages],
      ...(inputs.backup === undefined
        ? {}
        : {
            backup: {
              image: inputs.backup.image,
              pullSecret: ghcrPullSecretName,

              // half an hour after the atc gateway's backup, so the two never share the node's disk
              schedule: '0 4 * * *',
              timeZone: 'Australia/Melbourne',
              environment: buildNixieBackupEnv(inputs.backup.secrets),
            },
          }),
    },
    {
      provider: cluster,
      transforms: [
        ...(pull === undefined ? [] : [makeBackupPullWaitTransform(pull)]),
        ...(inputs.config.phase === 'stopped' ? [makeNixieStopTransform()] : []),
      ],
    },
  );

  const ingress = createNixieIngress(cluster, {
    namespace,
    hostname: inputs.config.hostname,
    dnsToken: inputs.secrets.dnsToken,
    zoneID: shape.zoneID,
    api: { service: nixie.api.metadata.name, port: nixieAPIPort },
    web: { service: nixie.web.metadata.name, port: nixieWebPort },
    routesNamespaces: shape.routesNamespaces,
  });

  if (inputs.backup !== undefined) {
    createNixieRestoreConfigMaps(cluster, {
      namespace,
      statefulSet: nixie.statefulSet,
      config,
    });
  }

  if (inputs.config.phase === undefined) {
    return ingress;
  }

  const target = createNixieV2Target(cluster, namespace, inputs.config.phase, nixie.component);

  return inputs.config.phase === 'stopped' ? { ...ingress, stopped: target.claim } : ingress;
}

interface SandboxImagesShape {
  readonly image: string;
  readonly secrets: Secret;
  readonly egressAllow: NetworkPolicy;
  readonly kubeconfig: Output<string>;
}

// nixie adds its sandbox images at start and is unready until impd holds them, so the Job adds them
// while the old nixie-0 still serves; a failed Job fails this Command, and Pulumi then leaves the
// StatefulSet unchanged
function createSandboxImagesCommand(shape: SandboxImagesShape): Command {
  const payload = shape.secrets.metadata.name.apply((name) =>
    JSON.stringify(buildNixieSandboxImagesPayload({ image: shape.image, secret: name })),
  );

  return new Command(
    'nixie-sandbox-images',
    buildNixieSandboxImagesCommandArgs({ payload, kubeconfig: shape.kubeconfig }),
    { dependsOn: [shape.secrets, shape.egressAllow] },
  );
}

interface SandboxImagesSecretsShape {
  readonly secretsFile: string;
  readonly ageKey: Output<string>;
}

// the Job reads this copy, because the Secret that the kit registers waits for the Job
function createSandboxImagesSecrets(
  cluster: Provider,
  namespace: Output<string>,
  shape: SandboxImagesSecretsShape,
): Secret {
  return new Secret(
    'nixie-sandbox-images-secrets',
    {
      metadata: { namespace },
      stringData: {
        // the sops file is encrypted already; the age identity beside it is the secret
        [nixieSecretsFileKey]: shape.secretsFile,
        [nixieAgeKeyKey]: secret(shape.ageKey),
      },
    },
    { provider: cluster },
  );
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
function makeBackupPullWaitTransform(pull: Secret): ResourceTransform {
  return (args) => {
    if (args.type !== 'kubernetes:batch/v1:CronJob' || args.name !== 'nixie-backup') {
      return { props: args.props, opts: args.opts };
    }

    const waits = args.opts.dependsOn ?? [];

    // the kit always passes a list, and an Output or a Promise of one cannot be added to here
    if (!Array.isArray(waits)) {
      throw new TypeError('the kit gave the nixie-backup CronJob a dependsOn that is not a list');
    }

    return { props: args.props, opts: { ...args.opts, dependsOn: [...waits, pull] } };
  };
}
