import { runOutput } from '@pulumi/command/local';
import { all, log, output, runtime, unsecret } from '@pulumi/pulumi';
import type { Input, Output } from '@pulumi/pulumi';

export interface NixieUpdateBackupInputs {
  readonly namespace: Output<string>;

  // the backup starts once this is known, so the copy is taken just before the roll
  readonly after: Input<string>;
  readonly image: string;

  // the release that may roll with no backup
  readonly updateWithoutBackup: string | undefined;
  readonly kubeconfig: Output<string>;
}

// Pulumi runs the program from infra/, on the deploy's runner or the owner's machine
const command = 'bun ../scripts/run-nixie-update-backup.ts';

// The namespace, once the backup before an update is done, so whatever takes it waits for that.
// This is a call in the program, which runs at every up. A resource would run only when its inputs
// change, so an up that failed after the backup would update nixie at the next try with no new one.
export function waitForNixieUpdateBackup(inputs: NixieUpdateBackupInputs): Output<string> {
  if (runtime.isDryRun()) {
    return inputs.namespace;
  }

  const gated = all([inputs.namespace, output(inputs.after)]).apply(([namespace]) =>
    runOutput({
      command,
      environment: {
        NIXIE_UPDATE_IMAGE: inputs.image,
        NIXIE_UPDATE_WITHOUT_BACKUP: inputs.updateWithoutBackup ?? '',
      },
      stdin: inputs.kubeconfig,
    }).apply(async (result) => {
      await log.info(String(result.stdout));

      return namespace;
    }),
  );

  // the kubeconfig and the Command's output are secrets, and the namespace is none
  return unsecret(gated);
}
