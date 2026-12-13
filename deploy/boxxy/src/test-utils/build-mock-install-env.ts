// A whole environment the server install starts from, with made-up secrets, a free port and the
// data folder given; overrides replace or add variables.
export function buildMockInstallEnv(
  dataFolder: string,
  overrides: Readonly<Record<string, string | undefined>> = {},
): Record<string, string | undefined> {
  return {
    BOXXY_DATA: dataFolder,
    BOXXY_PORT: '0',
    BOXXY_REPOS: 'acme/widgets,acme/gadgets',
    BOXXY_OWNER_TOKEN: 'owner-token-1111',
    BOXXY_LEAD_AGENT_TOKEN: 'lead-agent-token-2222',
    BOXXY_DEPLOY_TOKEN: 'deploy-token-3333',
    BOXXY_GITHUB_APP_ID: '424242',
    BOXXY_GITHUB_APP_PRIVATE_KEY: 'app-private-key-4444',
    BOXXY_PATHS_TOKEN: 'paths-token-5555',
    BOXXY_PEPYS_URL: 'http://127.0.0.1:9',
    PEPYS_BOXXY_TOKEN: 'quay-ingest-token',
    BOXXY_ATC_URL: 'http://127.0.0.1:9',
    BOXXY_ATC_TOKEN: 'atc-token-7777',
    BOXXY_ATC_SKILLS_ROOT: '/var/lib/boxxy-skills',
    CLAUDE_CODE_OAUTH_TOKEN: 'claude-token-6666',
    NOSLOP_GITHUB_APP_ID: '737373',
    NOSLOP_GITHUB_APP_PRIVATE_KEY: 'noslop-key',
    NOSLOP_GITHUB_APP_INSTALLATION_ID: '818181',
    PATH: '/usr/local/bin:/usr/bin:/bin',
    ...overrides,
  };
}
