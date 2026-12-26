import type { NixieArgs } from '@heynixie/pulumi-k8s';
import type { Provider } from '@pulumi/kubernetes';
import { PersistentVolumeClaim } from '@pulumi/kubernetes/core/v1';
import type { Output } from '@pulumi/pulumi';
import { interpolate } from '@pulumi/pulumi';
import { topology } from '@zgeoff/cloud-topology';
import type { NixieInputs } from '../inputs/index.ts';
import { buildNixieImpConfig } from '../shared/build-nixie-imp-config.ts';
import { ghcrPullSecretName } from './build-ghcr-pull-secret-args.ts';
import { buildNixieBackupEnv } from './build-nixie-backup-env.ts';

// The importer installs the store. Omitting claimName would install a second store.
export function buildNixieV2Args(
  cluster: Provider,
  namespace: Output<string>,
  inputs: NixieInputs,
) {
  const config = inputs.config;
  const imp = buildNixieImpConfig(topology);

  // Read the import before rollout. The managed claim publishes its phase only after rollout.
  const imported = PersistentVolumeClaim.get(
    'nixie-imported-data',
    interpolate`${namespace}/nixie-data`,
    { provider: cluster },
  );

  const claimName = imported.metadata.apply((metadata) =>
    requireImportedClaim(metadata, inputs.importedClaimUID),
  );

  return {
    namespace,
    claimName,
    storageClassName: 'local-path-retain',
    image: config.image,
    origin: `https://${config.hostname}`,
    rootKey: inputs.secrets.rootKey,
    settings: {
      owner_zone: config.ownerZone,
      wake_after: '15m',
      impd_url: imp.url,
      host_addresses: imp.host_addresses,
      egress_deny: imp.egress_deny,
      model_image: config.modelGuestImage,
      memory_index_tokens: 8000,
      captcha_solver: 'capsolver',
      backup_every: '24h',
      code_image: config.codeImage.replace(/:\d+\.\d+\.\d+@/u, '@'),
      computer_image: config.computerImage.replace(/:\d+\.\d+\.\d+@/u, '@'),
      render_image: config.drawImage.replace(/:\d+\.\d+\.\d+@/u, '@'),
    },
    secretFiles: {
      impd_token_path: inputs.secrets.impdToken,
      captcha_solver_key_path: inputs.secrets.capsolverKey,
    },
    backup: {
      image: inputs.backup.image,
      pullSecret: ghcrPullSecretName,
      schedule: '0 4 * * *',
      timeZone: 'Australia/Melbourne',
      environment: buildNixieBackupEnv(inputs.backup.secrets),
    },
  } satisfies NixieArgs;
}

interface ImportedClaim {
  readonly name: string;
  readonly uid: string;
}

export function requireImportedClaim(metadata: ImportedClaim, importedClaimUID: string): string {
  if (!importedClaimUID || metadata.uid !== importedClaimUID) {
    throw new Error('nixie v2 needs the claim that completed the offline import');
  }

  return metadata.name;
}
