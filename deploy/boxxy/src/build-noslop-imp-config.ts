import type { NoslopImpConfig } from '@zgeoff/boxxy-noslop/server';
import type { InstallPaths } from './build-install-paths.ts';
import type { InstallConfig } from './types.ts';

// The `noslop-imp` worker's configuration. impd holds the model and read secrets and adds them to
// each imp's requests, so none of them is here.
export function buildNoslopImpConfig(
  config: Pick<InstallConfig, 'impd' | 'repos' | 'path' | 'noslopApp'>,
  paths: Pick<InstallPaths, 'noslopHome'>,
): NoslopImpConfig {
  return {
    impd: config.impd,
    image: 'agent',
    repos: config.repos,
    configRepos: ['zgeoff/noslop-config', 'zgeoff/skills'],
    models: {
      codex: {
        secret: 'codex-chatgpt',
        paths: [
          '/backend-api/codex/**',
          '/backend-api/wham/accounts/check',
          '/backend-api/wham/settings/user',
          '/backend-api/wham/statsig/bootstrap',
          '/backend-api/ps/mcp',
          '/backend-api/ps/plugins/installed',
          '/backend-api/ps/plugins/suggested/codex',
        ],
      },
      claude: {
        secret: 'claude-setup-token',
        paths: ['/v1/messages', '/v1/messages/count_tokens'],
      },
    },

    // the environment of `noslop post` and `noslop check`. Each stops before it starts when HOME is
    // unset, because the image's user has no passwd entry to take one from.
    appEnv: {
      PATH: config.path,
      HOME: paths.noslopHome,
      NOSLOP_GITHUB_APP_ID: config.noslopApp.id,
      NOSLOP_GITHUB_APP_PRIVATE_KEY: config.noslopApp.privateKey,
      NOSLOP_GITHUB_APP_INSTALLATION_ID: config.noslopApp.installationID,
    },
  };
}
