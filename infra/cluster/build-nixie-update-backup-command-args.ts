import type { CommandArgs } from '@pulumi/command/local';
import type { Output } from '@pulumi/pulumi';

export interface NixieUpdateBackupCommandInputs {
  readonly image: string;

  // the release that may roll with no backup
  readonly updateWithoutBackup: string | undefined;
  readonly kubeconfig: Output<string>;
}

// Pulumi runs the program from infra/, on the deploy's runner or the owner's machine
const command = 'bun ../scripts/run-nixie-update-backup.ts';

export function buildNixieUpdateBackupCommandArgs(
  inputs: NixieUpdateBackupCommandInputs,
): CommandArgs {
  return {
    // a failed create or update runs again at the next apply, so an apply is the retry
    create: command,
    update: command,
    environment: {
      NIXIE_UPDATE_IMAGE: inputs.image,
      NIXIE_UPDATE_WITHOUT_BACKUP: inputs.updateWithoutBackup ?? '',
    },
    stdin: inputs.kubeconfig,
    addPreviousOutputInEnv: false,
  };
}
