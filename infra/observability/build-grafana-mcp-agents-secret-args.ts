import type { SecretArgs } from '@pulumi/kubernetes/core/v1';
import type { Output } from '@pulumi/pulumi';
import { secret } from '@pulumi/pulumi';
import type { GrafanaMCPAgentsTokens } from './types.ts';

export const grafanaMCPAgentsViewerTokenKey = 'viewer-token';
export const grafanaMCPAgentsCallerTokenKey = 'caller-token';

// no fixed name: Pulumi replaces the Secret when a token changes, so the pod rolls onto the new
// name and reads the new token
export function buildGrafanaMCPAgentsSecretArgs(
  namespace: Output<string>,
  tokens: GrafanaMCPAgentsTokens,
) {
  return {
    metadata: { namespace },
    stringData: {
      [grafanaMCPAgentsViewerTokenKey]: secret(tokens.viewer),
      [grafanaMCPAgentsCallerTokenKey]: secret(tokens.caller),
    },
  } satisfies SecretArgs;
}
