import type { SecretArgs } from '@pulumi/kubernetes/core/v1';
import type { Output } from '@pulumi/pulumi';
import { secret } from '@pulumi/pulumi';

export const grafanaMCPTokenKey = 'token';

// no fixed name: Pulumi replaces the Secret when the token changes, so the pod rolls onto the new
// name and reads the new token
export function buildGrafanaMCPSecretArgs(namespace: Output<string>, token: Output<string>) {
  return {
    metadata: { namespace },
    stringData: { [grafanaMCPTokenKey]: secret(token) },
  } satisfies SecretArgs;
}
