import type { CommandArgs } from '@pulumi/command/local';
import type { Output } from '@pulumi/pulumi';
import { buildOpCredentialTemplate } from '../shared/build-op-credential-template.ts';

export interface ImpKeySyncInputs {
  readonly key: Output<string>;
  readonly keyID: Output<string>;
}

// The key reaches op as an item template on stdin, never in its arguments.
export function buildImpKeySyncArgs(
  inputs: ImpKeySyncInputs,
): CommandArgs & { readonly stdin: Output<string> } {
  return {
    create: 'op item edit imp-tailscale-authkey --vault cloud > /dev/null',
    stdin: buildOpCredentialTemplate(inputs.key),
    triggers: [inputs.keyID],
    logging: 'none',
  };
}
