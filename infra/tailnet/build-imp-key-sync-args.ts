import type { CommandArgs } from '@pulumi/command/local';
import type { Output } from '@pulumi/pulumi';
import { buildOpCredentialEdit } from '../shared/build-op-credential-edit.ts';
import { buildOpCredentialTemplate } from '../shared/build-op-credential-template.ts';

export interface ImpKeySyncInputs {
  readonly key: Output<string>;
  readonly keyID: Output<string>;
}

// The key reaches op as an item template on stdin, never in its arguments. An op error can echo
// what it was given, and Pulumi reports a failed command's stderr, so op's output stays off, and
// so does a trace, which would show the item.
export function buildImpKeySyncArgs(
  inputs: ImpKeySyncInputs,
): CommandArgs & { readonly create: string; readonly stdin: Output<string> } {
  return {
    create: [
      'set +x;',
      buildOpCredentialEdit({ item: 'imp-tailscale-authkey', vault: 'cloud' }),
      '||',
      "{ echo 'imp-key-to-1password: op could not write the imp-tailscale-authkey item in the cloud vault' >&2; exit 1; }",
    ].join(' '),
    stdin: buildOpCredentialTemplate(inputs.key),
    triggers: [inputs.keyID],
    logging: 'none',
  };
}
