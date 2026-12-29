import { expect, test } from 'bun:test';
import { secret } from '@pulumi/pulumi';
import { buildNixieUpdateBackupCommandArgs } from './build-nixie-update-backup-command-args.ts';

test('it runs the backup script on a create and an update, with the target image in the environment and the kubeconfig on stdin', () => {
  const kubeconfig = secret('apiVersion: v1\n');

  const args = buildNixieUpdateBackupCommandArgs({
    image: 'ghcr.io/zgeoff/nixie:2.0.0@sha256:bb',
    updateWithoutBackup: undefined,
    kubeconfig,
  });

  expect(args).toStrictEqual({
    create: 'bun ../scripts/run-nixie-update-backup.ts',
    update: 'bun ../scripts/run-nixie-update-backup.ts',
    environment: {
      NIXIE_UPDATE_IMAGE: 'ghcr.io/zgeoff/nixie:2.0.0@sha256:bb',
      NIXIE_UPDATE_WITHOUT_BACKUP: '',
    },
    stdin: kubeconfig,
    addPreviousOutputInEnv: false,
  });
});
