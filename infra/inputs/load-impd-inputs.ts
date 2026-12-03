import type { Output } from '@pulumi/pulumi';
import { secret } from '@pulumi/pulumi';
import { requireVariable } from './require-variable.ts';
import type { Environment, ImpdInputs, ImpdSecretName, StackConfig } from './types.ts';

const need = 'the impd group needs it while stack config "impd" is true';

// setting stack config "impd" approves the group; with it, the token and each secret's value are
// required, so a run without them fails instead of planning to drop every impd resource
export function loadImpdInputs(
  stackConfig: Pick<StackConfig, 'getBoolean'>,
  env: Environment,
): { readonly impd?: ImpdInputs } {
  if (stackConfig.getBoolean('impd') !== true) {
    return {};
  }

  return {
    impd: {
      token: secret(requireVariable(env, 'IMPD_TOKEN', need).trim()),
      secretValues: {
        boxxy: requireSecretValue(env, 'boxxy'),
        'boxxy-github-token': requireSecretValue(env, 'boxxy-github-token'),
        'pepys-telemetry': requireSecretValue(env, 'pepys-telemetry'),
        'op-connect': requireSecretValue(env, 'op-connect'),
        'preview-model': requireSecretValue(env, 'preview-model'),
        'preview-model-counted': requireSecretValue(env, 'preview-model-counted'),
        'github-imp-agents': requireSecretValue(env, 'github-imp-agents'),
        'linear-imp-agents': requireSecretValue(env, 'linear-imp-agents'),
      },
    },
  };
}

const secretVariables = {
  boxxy: 'BOXXY_WORKER_TOKEN',
  'boxxy-github-token': 'BOXXY_GITHUB_TOKEN',
  'pepys-telemetry': 'PEPYS_TELEMETRY_TOKEN',
  'op-connect': 'ONEPASSWORD_CONNECT_TOKEN',
  'preview-model': 'NIXIE_MODEL_CREDENTIAL',
  'preview-model-counted': 'NIXIE_MODEL_CREDENTIAL',
  'github-imp-agents': 'GITHUB_IMP_AGENTS_TOKEN',
  'linear-imp-agents': 'LINEAR_IMP_AGENTS_TOKEN',
} as const satisfies Readonly<Record<ImpdSecretName, string>>;

// impz secret add stores the first line of its stdin, trimmed, so a value read here matches only
// when it is trimmed too
function requireSecretValue(env: Environment, name: ImpdSecretName): Output<string> {
  return secret(requireVariable(env, secretVariables[name], need).trim());
}
