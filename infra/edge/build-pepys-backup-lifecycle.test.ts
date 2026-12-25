import { expect, test } from 'bun:test';
import { buildPepysBackupLifecycle } from './build-pepys-backup-lifecycle.ts';

test('it expires only what sits under deleted/ after 30 days and keeps the multipart abort', () => {
  expect(buildPepysBackupLifecycle('account-for-tests')).toStrictEqual({
    accountId: 'account-for-tests',
    bucketName: 'geoff-cloud-pepys',
    rules: [
      {
        id: 'Default Multipart Abort Rule',
        enabled: true,
        conditions: { prefix: '' },
        abortMultipartUploadsTransition: { condition: { type: 'Age', maxAge: 604_800 } },
      },
      {
        id: 'expire-deleted',
        enabled: true,
        conditions: { prefix: 'deleted/' },
        deleteObjectsTransition: { condition: { type: 'Age', maxAge: 2_592_000 } },
      },
    ],
  });
});
