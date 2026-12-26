import type { Output } from '@pulumi/pulumi';
import type { NixieBackupInputs } from '../inputs/index.ts';
import { buildNixieBackupEnv } from './build-nixie-backup-env.ts';
import type { createNixieV2Target } from './create-nixie-v2-target.ts';

interface CurrentNixie {
  readonly hostname: string;
  readonly dataRepository: Output<string>;
}

interface NixieV2Inputs {
  readonly image: string;
  readonly rootKey: Output<string>;
  readonly ownerZone: string;
  readonly impdURL: string;
  readonly impdToken: Output<string>;
  readonly backup: {
    readonly image: string;
    readonly secrets: Omit<NixieBackupInputs['secrets'], 'dataRepository' | 'keyRepository'>;
  };
}

// The importer installs the store. Only pass its completed claim UID after it has unmounted
// the volume. Omitting claimName would ask the kit to install a second store.
export function buildNixieV2Args(
  target: ReturnType<typeof createNixieV2Target>,
  importedClaimUID: string,
  current: CurrentNixie,
  inputs: NixieV2Inputs,
) {
  const claimName = target.claim.metadata.apply((metadata) => {
    if (!importedClaimUID || metadata.uid !== importedClaimUID) {
      throw new Error('nixie v2 needs the claim that completed the offline import');
    }

    return metadata.name;
  });

  const repository = current.dataRepository;

  return {
    namespace: target.namespace,
    claimName,
    storageClassName: 'local-path-retain',
    image: inputs.image,
    origin: `https://${current.hostname}`,
    rootKey: inputs.rootKey,
    settings: { owner_zone: inputs.ownerZone, impd_url: inputs.impdURL },
    secretFiles: { impd_token_path: inputs.impdToken },
    backup: {
      image: inputs.backup.image,
      environment: buildNixieBackupEnv({
        ...inputs.backup.secrets,
        dataRepository: repository.apply((path) => `${path}-v2`),
        keyRepository: repository.apply((path) => `${path}-v2-keys`),
      }),
    },
  };
}
