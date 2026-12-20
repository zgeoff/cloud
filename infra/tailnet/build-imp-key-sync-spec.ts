import type { CommandArgs } from '@pulumi/command/local';
import type { CustomResourceOptions, Output } from '@pulumi/pulumi';
import { buildOpCredentialEdit } from '../shared/build-op-credential-edit.ts';
import { buildOpCredentialTemplate } from '../shared/build-op-credential-template.ts';

export interface ImpKeySyncInputs {
  readonly key: Output<string>;
  readonly keyID: Output<string>;
}

interface ImpKeySyncSpec {
  readonly args: CommandArgs & {
    readonly create: string;
    readonly update: string;
    readonly stdin: Output<string>;
  };
  readonly options: CustomResourceOptions;
}

// The key reaches op as an item template on stdin, never in its arguments. An op error can echo
// what it was given, and Pulumi reports a failed command's stderr, so op's output stays off, and
// so does a trace, which would show the item.
export function buildImpKeySyncSpec(inputs: ImpKeySyncInputs): ImpKeySyncSpec {
  return {
    args: {
      create: [
        'set +x;',
        buildOpCredentialEdit({ item: 'imp-tailscale-authkey', vault: 'cloud' }),
        '||',
        "{ echo 'imp-key-to-1password: op could not write the imp-tailscale-authkey item in the cloud vault' >&2; exit 1; }",
      ].join(' '),
      stdin: buildOpCredentialTemplate(inputs.key),

      // pulumi-command runs create again on an update with no update command, so an edit to the
      // command text alone would copy the same key again, from a release job whose service account
      // can't reach the cloud vault
      update: ':',
      triggers: [inputs.keyID],
      logging: 'none',
    },

    // with an update command set, a changed trigger only updates, so a new key would not be copied
    options: { replaceOnChanges: ['triggers'] },
  };
}
