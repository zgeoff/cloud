import type { InstallPaths } from './build-install-paths.ts';
import type { InstallConfig } from './types.ts';

// noslop's whole environment. It carries the sign-in of both model adapters, so a change of adapter
// in noslop's shared config needs no new image.
export function buildNoslopEnv(
  config: Pick<InstallConfig, 'path' | 'claudeToken' | 'noslopApp'>,
  paths: Pick<InstallPaths, 'noslopHome' | 'codexHome'>,
): Readonly<Record<string, string>> {
  return {
    PATH: config.path,
    HOME: paths.noslopHome,
    CODEX_HOME: paths.codexHome,
    CLAUDE_CODE_OAUTH_TOKEN: config.claudeToken,
    NOSLOP_GITHUB_APP_ID: config.noslopApp.id,
    NOSLOP_GITHUB_APP_PRIVATE_KEY: config.noslopApp.privateKey,
    NOSLOP_GITHUB_APP_INSTALLATION_ID: config.noslopApp.installationID,
  };
}
