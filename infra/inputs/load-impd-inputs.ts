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
        'boxxy-imp-door': requireSecretValue(env, 'boxxy-imp-door'),
        'boxxy-github-token': requireSecretValue(env, 'boxxy-github-token'),
        'pepys-telemetry': requireSecretValue(env, 'pepys-telemetry'),
        'op-connect': requireSecretValue(env, 'op-connect'),
        'preview-model-counted': requireSecretValue(env, 'preview-model-counted'),
        'github-imp-agents': requireSecretValue(env, 'github-imp-agents'),
        'linear-imp-agents': requireSecretValue(env, 'linear-imp-agents'),
        'gh-read': requireSecretValue(env, 'gh-read'),
        'gh-build': requireSecretValue(env, 'gh-build'),
      },
      githubApp: {
        clientID: requireVariable(env, 'ZGEOFF_AGENTS_GITHUB_APP_CLIENT_ID', need).trim(),
        installationID: requireVariable(
          env,
          'ZGEOFF_AGENTS_GITHUB_APP_INSTALLATION_ID',
          need,
        ).trim(),
      },
    },
  };
}

const secretVariables = {
  'boxxy-imp-door': 'BOXXY_IMP_DOOR_TOKEN',
  'boxxy-github-token': 'BOXXY_GITHUB_TOKEN',
  'pepys-telemetry': 'PEPYS_TELEMETRY_TOKEN',
  'op-connect': 'ONEPASSWORD_CONNECT_TOKEN',
  'preview-model-counted': 'NIXIE_MODEL_CREDENTIAL',
  'github-imp-agents': 'GITHUB_IMP_AGENTS_TOKEN',
  'linear-imp-agents': 'LINEAR_IMP_AGENTS_TOKEN',
  'gh-read': 'ZGEOFF_AGENTS_GITHUB_APP_PRIVATE_KEY',
  'gh-build': 'ZGEOFF_AGENTS_GITHUB_APP_PRIVATE_KEY',
} as const satisfies Readonly<Record<ImpdSecretName, string>>;

// the trim keeps a value the same between runs, whatever whitespace its item ends with; the
// provider sends the value whole, so a github-app secret's multi-line PEM key arrives intact
function requireSecretValue(env: Environment, name: ImpdSecretName): Output<string> {
  return secret(requireVariable(env, secretVariables[name], need).trim());
}
