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

// The public door's variables, which are both set or both left out.
const doorVariables = ['BOXXY_DOOR_PUBLIC_URL', 'BOXXY_DOOR_PORT'] as const;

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
  // the public door's two variables go together: both set turns it on, neither leaves it off, and
  // one alone is a missing variable
  const doorVariablesSet = doorVariables.filter((name) => (env[name] ?? '') !== '');

  const doorMissing =
    doorVariablesSet.length === 1 ? doorVariables.filter((name) => (env[name] ?? '') === '') : [];

  const missing = [...variables.filter((name) => (env[name] ?? '') === ''), ...doorMissing];

  if (missing.length > 0) {
    return {
      kind: 'refused',
      message: `the boxxy server can't start without these variables, which are missing or empty: ${missing.join(', ')}`,
    };
  }

  const valueOf = (name: Variable | (typeof doorVariables)[number]): string => env[name] ?? '';
  const port = Number(valueOf('BOXXY_PORT'));
  const githubAppID = Number(valueOf('BOXXY_GITHUB_APP_ID'));
  const repos = valueOf('BOXXY_REPOS').split(',');
  const doorPort = Number(valueOf('BOXXY_DOOR_PORT'));
  const doorEnabled = doorVariablesSet.length === doorVariables.length;

  const unreadable = [
    ...(Number.isInteger(port) && port >= 0 && port <= 65_535 ? [] : ['BOXXY_PORT']),
    ...(Number.isInteger(githubAppID) && githubAppID > 0 ? [] : ['BOXXY_GITHUB_APP_ID']),
    ...(repos.every((repo) => repoPattern.test(repo)) ? [] : ['BOXXY_REPOS']),
    ...(!doorEnabled || (Number.isInteger(doorPort) && doorPort >= 0 && doorPort <= 65_535)
      ? []
      : ['BOXXY_DOOR_PORT']),
    ...(!doorEnabled || isDoorPublicURL(valueOf('BOXXY_DOOR_PUBLIC_URL'))
      ? []
      : ['BOXXY_DOOR_PUBLIC_URL']),
  ];

  if (unreadable.length > 0) {
    return {
      kind: 'refused',
      message: `the boxxy server can't read these variables: ${unreadable.join(', ')}. Set BOXXY_PORT to a port, BOXXY_GITHUB_APP_ID to the App's number, and BOXXY_REPOS to owner/name pairs joined by commas. Set BOXXY_DOOR_PORT to a port and BOXXY_DOOR_PUBLIC_URL to the door's https origin, with no path`,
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
      door: doorEnabled
        ? { publicURL: valueOf('BOXXY_DOOR_PUBLIC_URL'), port: doorPort }
        : undefined,
      claudeToken: valueOf('CLAUDE_CODE_OAUTH_TOKEN'),
      noslopApp: {
        id: valueOf('NOSLOP_GITHUB_APP_ID'),
        privateKey: valueOf('NOSLOP_GITHUB_APP_PRIVATE_KEY'),
        installationID: valueOf('NOSLOP_GITHUB_APP_INSTALLATION_ID'),
      },
    },
  };
}

// The door's public address: an https origin alone, with no path, query, fragment or sign-in.
// The listener binds 0.0.0.0, where the door refuses an http address, even a loopback one.
function isDoorPublicURL(value: string): boolean {
  if (!URL.canParse(value)) {
    return false;
  }

  const url = new URL(value);

  return url.protocol === 'https:' && (value === url.origin || value === `${url.origin}/`);
}
