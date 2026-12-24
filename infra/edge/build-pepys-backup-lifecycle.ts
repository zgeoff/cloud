import type { R2BucketLifecycleArgs } from '@pulumi/cloudflare';
import { pepysWorkloads } from '../shared/pepys-workloads.ts';

const secondsPerDay = 86_400;

// The resource writes the bucket's whole rule set, so R2's own default rule is listed too. Deleting
// the resource leaves the rules on the bucket: the provider's delete calls nothing.
export function buildPepysBackupLifecycle(accountID: string): R2BucketLifecycleArgs {
  return {
    accountId: accountID,
    bucketName: pepysWorkloads.backup.r2Bucket,

    // in the order of their ids: the API can return them sorted, which a preview shows as a change
    // (cloudflare/terraform-provider-cloudflare issue 7506)
    rules: [
      {
        id: 'Default Multipart Abort Rule',
        enabled: true,
        conditions: { prefix: '' },
        abortMultipartUploadsTransition: {
          condition: { type: 'Age', maxAge: 7 * secondsPerDay },
        },
      },
      {
        // the prefix that deploy/pepys/backup/backup.sh moves removed and replaced objects to; the
        // live copy sits outside it
        id: 'expire-deleted',
        enabled: true,
        conditions: { prefix: 'deleted/' },
        deleteObjectsTransition: { condition: { type: 'Age', maxAge: 30 * secondsPerDay } },
      },
    ],
  };
}
