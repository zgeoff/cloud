import { readFileSync } from 'node:fs';
import type { Provider } from '@pulumi/kubernetes';
import { CronJob } from '@pulumi/kubernetes/batch/v1';
import { Secret } from '@pulumi/kubernetes/core/v1';
import type { Output, Resource } from '@pulumi/pulumi';
import type { NixieStoreBackupInputs } from '../inputs/index.ts';
import { ghcrPullSecretName } from './build-ghcr-pull-secret-args.ts';
import { buildNixieStoreBackupPodSpec } from './build-nixie-store-backup-pod-spec.ts';

interface NixieStoreBackupJobInputs {
  readonly namespace: Output<string>;
  readonly nixieImage: string;
  readonly claim: Output<string>;
  readonly backup: NixieStoreBackupInputs;

  // the server that makes the copy, and the Secret that pulls the restic image
  readonly dependsOn: readonly Resource[];
}

export function createNixieStoreBackupJob(
  cluster: Provider,
  inputs: NixieStoreBackupJobInputs,
): CronJob {
  const env = new Secret(
    'nixie-store-backup',
    {
      // a fixed name, because the restore steps of docs/runbooks/nixie.md name it
      metadata: { name: 'nixie-store-backup', namespace: inputs.namespace },
      stringData: {
        RESTIC_REPOSITORY: inputs.backup.secrets.repository,
        RESTIC_PASSWORD: inputs.backup.secrets.password,
        AWS_ACCESS_KEY_ID: inputs.backup.secrets.accessKeyID,
        AWS_SECRET_ACCESS_KEY: inputs.backup.secrets.secretAccessKey,
        AWS_DEFAULT_REGION: 'auto',
      },
    },
    { provider: cluster, deleteBeforeReplace: true },
  );

  const script = readFileSync(
    new URL('../../deploy/nixie/backup/backup.sh', import.meta.url),
    'utf8',
  );

  return new CronJob(
    'nixie-store-backup',
    {
      metadata: { name: 'nixie-store-backup', namespace: inputs.namespace },
      spec: {
        // half an hour after boxxy's backup, so no two backups share the node's disk
        schedule: '30 5 * * *',
        timeZone: 'Australia/Melbourne',
        suspend: false,
        concurrencyPolicy: 'Forbid',
        jobTemplate: {
          spec: {
            backoffLimit: 2,
            template: {
              spec: buildNixieStoreBackupPodSpec({
                script,
                nixieImage: inputs.nixieImage,
                image: inputs.backup.image,

                // one node, so ReadWriteOnce allows the claim beside the server
                claim: inputs.claim,
                envSecret: 'nixie-store-backup',
                pullSecret: ghcrPullSecretName,
              }),
            },
          },
        },
      },
    },
    { provider: cluster, dependsOn: [env, ...inputs.dependsOn] },
  );
}
