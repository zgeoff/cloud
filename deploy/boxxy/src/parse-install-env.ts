import type { InstallConfig } from './types.ts';

// Each variable the install reads, the secrets among them.
const variables = [
  'BOXXY_DATA',
  'BOXXY_PORT',
  'BOXXY_REPOS',
  'BOXXY_OWNER_TOKEN',
  'BOXXY_LEAD_AGENT_TOKEN',
  'BOXXY_DEPLOY_TOKEN',
  'BOXXY_GITHUB_APP_ID',
  'BOXXY_GITHUB_APP_PRIVATE_KEY',
  'BOXXY_PATHS_TOKEN',
  'BOXXY_ATC_URL',
  'BOXXY_ATC_TOKEN',
  'BOXXY_PEPYS_URL',
  'PEPYS_BOXXY_TOKEN',
  'BOXXY_ATC_SKILLS_ROOT',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'NOSLOP_GITHUB_APP_ID',
  'NOSLOP_GITHUB_APP_PRIVATE_KEY',
  'NOSLOP_GITHUB_APP_INSTALLATION_ID',
  'PATH',
] as const;

type Variable = (typeof variables)[number];

export type ParsedInstallEnv =
  | { readonly kind: 'ok'; readonly config: InstallConfig }
  | { readonly kind: 'refused'; readonly message: string };

const repoPattern = /^[\w.-]+\/[\w.-]+$/u;

// The install's configuration from the server's environment, or one message that names every
// missing or unreadable variable and never a value.
export function parseInstallEnv(
  env: Readonly<Record<string, string | undefined>>,
): ParsedInstallEnv {
  const missing = variables.filter((name) => (env[name] ?? '') === '');

  if (missing.length > 0) {
    return {
      kind: 'refused',
      message: `the boxxy server can't start without these variables, which are missing or empty: ${missing.join(', ')}`,
    };
  }

  const valueOf = (name: Variable): string => env[name] ?? '';
  const port = Number(valueOf('BOXXY_PORT'));
  const githubAppID = Number(valueOf('BOXXY_GITHUB_APP_ID'));
  const repos = valueOf('BOXXY_REPOS').split(',');

  const unreadable = [
    ...(Number.isInteger(port) && port >= 0 && port <= 65_535 ? [] : ['BOXXY_PORT']),
    ...(Number.isInteger(githubAppID) && githubAppID > 0 ? [] : ['BOXXY_GITHUB_APP_ID']),
    ...(repos.every((repo) => repoPattern.test(repo)) ? [] : ['BOXXY_REPOS']),
  ];

  if (unreadable.length > 0) {
    return {
      kind: 'refused',
      message: `the boxxy server can't read these variables: ${unreadable.join(', ')}. Set BOXXY_PORT to a port, BOXXY_GITHUB_APP_ID to the App's number, and BOXXY_REPOS to owner/name pairs joined by commas`,
    };
  }

  return {
    kind: 'ok',
    config: {
      dataFolder: valueOf('BOXXY_DATA'),
      port,
      repos,
      path: valueOf('PATH'),
      callerTokens: {
        owner: valueOf('BOXXY_OWNER_TOKEN'),
        'lead-agent': valueOf('BOXXY_LEAD_AGENT_TOKEN'),
        deploy: valueOf('BOXXY_DEPLOY_TOKEN'),
      },
      githubApp: { id: githubAppID, privateKey: valueOf('BOXXY_GITHUB_APP_PRIVATE_KEY') },
      pathsToken: valueOf('BOXXY_PATHS_TOKEN'),
      pepys: { url: valueOf('BOXXY_PEPYS_URL'), token: valueOf('PEPYS_BOXXY_TOKEN') },
      atc: {
        url: valueOf('BOXXY_ATC_URL'),
        token: valueOf('BOXXY_ATC_TOKEN'),
        skillsRoot: valueOf('BOXXY_ATC_SKILLS_ROOT'),
      },
      claudeToken: valueOf('CLAUDE_CODE_OAUTH_TOKEN'),
      noslopApp: {
        id: valueOf('NOSLOP_GITHUB_APP_ID'),
        privateKey: valueOf('NOSLOP_GITHUB_APP_PRIVATE_KEY'),
        installationID: valueOf('NOSLOP_GITHUB_APP_INSTALLATION_ID'),
      },
    },
  };
}
