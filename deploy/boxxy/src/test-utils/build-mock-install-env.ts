import { stubReadApp } from './stub-read-app.ts';

// A whole environment the server install starts from, with made-up secrets, the stand-in read App,
// a free port, the data folder given, and an imp door that trusts one made-up impd and lists no imp; overrides replace or
// add variables.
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
    BOXXY_READ_APP_CLIENT_ID: stubReadApp.clientID,
    BOXXY_READ_APP_INSTALLATION_ID: stubReadApp.installationID,
    BOXXY_READ_APP_PRIVATE_KEY: stubReadApp.privateKeyPEM,
    BOXXY_PEPYS_URL: 'http://127.0.0.1:9',
    BOXXY_PEPYS_API_URL: 'http://127.0.0.1:9',
    PEPYS_BOXXY_TOKEN: 'quay-ingest-token',
    BOXXY_ATC_URL: 'http://127.0.0.1:9',
    BOXXY_ATC_TOKEN: 'atc-token-7777',
    BOXXY_ATC_SKILLS_ROOT: '/var/lib/boxxy-skills',
    CLAUDE_CODE_OAUTH_TOKEN: 'claude-token-6666',
    NOSLOP_GITHUB_APP_ID: '737373',
    NOSLOP_GITHUB_APP_PRIVATE_KEY: 'noslop-key',
    NOSLOP_GITHUB_APP_INSTALLATION_ID: '818181',
    BOXXY_IMPD_URL: 'https://impd.example.test',
    BOXXY_IMPD_TOKEN: 'impd-token-8888',
    BOXXY_IMP_AUDIENCE: 'boxxy.imp.example',
    BOXXY_IMP_ISSUERS: JSON.stringify([
      {
        issuer: 'imp-host-test',
        keys: [
          {
            kty: 'EC',
            crv: 'P-256',
            x: 'u8_A6Vi8NHgjsucmVwap6IwFZp9gweACQbkU7iN00c8',
            y: 'QhpnP2KkHisKTOuBf4nBY3chK5MuQvPvy4nXa6qmBlE',
            kid: 'imp-host-test-key-1',
            alg: 'ES256',
            use: 'sig',
          },
        ],
        retire: [],
      },
    ]),
    BOXXY_IMP_CALLERS: '[]',
    PATH: '/usr/local/bin:/usr/bin:/bin',
    ...overrides,
  };
}
