import type { Output } from '@pulumi/pulumi';

// op reads a piped stdin as an item template, so a secret sent this way never reaches op's
// arguments, which any process on the host can list.
export function buildOpCredentialTemplate(key: Output<string>): Output<string> {
  return key.apply((value) =>
    JSON.stringify({ fields: [{ id: 'credential', type: 'CONCEALED', value }] }),
  );
}
