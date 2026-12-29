import { secret } from '@pulumi/pulumi';
import { z } from 'zod';
import { findResticBackup } from './find-restic-backup.ts';
import { parseStackObject } from './parse-stack-object.ts';
import { requireGeoffCloudHostname } from './require-geoff-cloud-hostname.ts';
import { requirePinnedImage } from './require-pinned-image.ts';
import { requireVariable } from './require-variable.ts';
import type { BackupImage, Environment, NixieInputs, StackConfig } from './types.ts';

const nixieNeed = 'nixie needs it while stack config "nixie" is set';

const nixieConfigSchema = z.strictObject({
  phase: z.literal('v2'),
  image: z.string(),
  hostname: z.string(),
  backupImage: z.string(),
  ownerZone: z.string().trim().min(1),
  modelGuestImage: z.string().regex(/^oven\/bun:\w[\w.-]{0,127}@sha256:[a-f0-9]{64}$/u),
  codeImage: z.string(),
  computerImage: z.string(),
  drawImage: z.string(),
});

export function loadNixieInputs(
  stackConfig: Pick<StackConfig, 'getObject'>,
  env: Environment,
  storeBackupImage: BackupImage | undefined,
): { readonly nixie?: NixieInputs } {
  const raw = stackConfig.getObject('nixie');

  if (raw === undefined) {
    return {};
  }

  const { backupImage, ...config } = parseStackObject('nixie', raw, nixieConfigSchema);

  requirePinnedImage('nixie.image', config.image);
  requireGeoffCloudHostname('nixie.hostname', config.hostname);

  const release = /^ghcr\.io\/zgeoff\/nixie:(?<release>\d+\.\d+\.\d+)@/u.exec(config.image)
    ?.groups?.['release'];

  if (release === undefined) {
    throw new Error('nixie.image needs a pinned nixie release');
  }

  requireReleaseImage('backupImage', backupImage, 'nixie-backup', release);
  requireReleaseImage('codeImage', config.codeImage, 'nixie-code', release);
  requireReleaseImage('computerImage', config.computerImage, 'nixie-computer', release);
  requireReleaseImage('drawImage', config.drawImage, 'nixie-render', release);

  const importedClaimUID = requireVariable(env, 'NIXIE_IMPORTED_CLAIM_UID', nixieNeed).trim();

  if (!z.uuid().safeParse(importedClaimUID).success) {
    throw new Error('NIXIE_IMPORTED_CLAIM_UID must be the UID of the imported claim');
  }

  if (storeBackupImage === undefined) {
    throw new Error("nixie's backup needs the gateway's backup image and GHCR login");
  }

  const storage = {
    NIXIE_R2_ACCESS_KEY_ID: env['NIXIE_R2_ACCESS_KEY_ID'],
    NIXIE_R2_SECRET_ACCESS_KEY: env['NIXIE_R2_SECRET_ACCESS_KEY'],
    NIXIE_R2_ENDPOINT: env['NIXIE_R2_ENDPOINT'],
    NIXIE_R2_BUCKET: env['NIXIE_R2_BUCKET'],
    NIXIE_RESTIC_PASSWORD: requireVariable(env, 'NIXIE_V2_RESTIC_PASSWORD', nixieNeed),
  };

  const target = { prefix: 'NIXIE', label: "nixie's backup" };
  const backup = findResticBackup(storage, { ...target, path: 'nixie-v2' });
  const storeBackup = findResticBackup(storage, { ...target, path: 'nixie-store' });

  if (backup === undefined || storeBackup === undefined) {
    throw new Error('nixie v2 needs a backup repository');
  }

  const rootKey = requireVariable(env, 'NIXIE_V2_ROOT_KEY', nixieNeed).trim();

  if (!z.base64().safeParse(rootKey).success || Buffer.byteLength(rootKey, 'base64') !== 32) {
    throw new Error('NIXIE_V2_ROOT_KEY must be 32 bytes in base64');
  }

  return {
    nixie: {
      config,
      importedClaimUID,
      secrets: {
        rootKey: secret(rootKey),
        ownerName: secret(requireVariable(env, 'NIXIE_V2_OWNER_NAME', nixieNeed)),
        capsolverKey: secret(requireVariable(env, 'NIXIE_V2_CAPSOLVER_KEY', nixieNeed)),
        impdToken: secret(requireVariable(env, 'NIXIE_IMPD_TOKEN', nixieNeed).trim()),
        dnsToken: secret(requireVariable(env, 'CLOUDFLARE_API_TOKEN', nixieNeed)),
      },
      backup: {
        image: backupImage,
        pullCredential: storeBackupImage.pullCredential,
        secrets: {
          dataRepository: secret(backup.repository),
          dataPassword: secret(backup.password),
          keyRepository: secret(`${backup.repository}-keys`),
          keyPassword: secret(requireVariable(env, 'NIXIE_V2_KEY_RESTIC_PASSWORD', nixieNeed)),
          accessKeyID: secret(backup.accessKeyID),
          secretAccessKey: secret(backup.secretAccessKey),
        },
      },
      storeBackup: {
        image: storeBackupImage.reference,
        secrets: {
          repository: secret(storeBackup.repository),
          password: secret(storeBackup.password),
          accessKeyID: secret(storeBackup.accessKeyID),
          secretAccessKey: secret(storeBackup.secretAccessKey),
        },
      },
    },
  };
}

function requireReleaseImage(
  key: string,
  image: string,
  repository: string,
  release: string,
): void {
  requirePinnedImage(`nixie.${key}`, image);

  if (!image.startsWith(`ghcr.io/zgeoff/${repository}:${release}@`)) {
    throw new Error(`nixie.${key} must name ${repository} from the release of nixie.image`);
  }
}
