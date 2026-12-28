import { expect, test } from 'bun:test';
import { buildNoslopImpConfig } from './build-noslop-imp-config.ts';

test("it runs each review in an agent imp with both models' secrets, and gives noslop's post and check the App's keys alone", () => {
  const built = buildNoslopImpConfig(
    {
      impd: { url: 'https://impd.example.test', token: 'impd-token-5151' },
      repos: ['acme/widgets'],
      path: '/usr/local/bin:/usr/bin',
      noslopApp: { id: '525252', privateKey: 'app-key', installationID: '636363' },
    },
    { noslopHome: '/data/home/noslop' },
  );

  expect(built).toStrictEqual({
    impd: { url: 'https://impd.example.test', token: 'impd-token-5151' },
    image: 'agent',
    repos: ['acme/widgets'],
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
    appEnv: {
      PATH: '/usr/local/bin:/usr/bin',
      HOME: '/data/home/noslop',
      NOSLOP_GITHUB_APP_ID: '525252',
      NOSLOP_GITHUB_APP_PRIVATE_KEY: 'app-key',
      NOSLOP_GITHUB_APP_INSTALLATION_ID: '636363',
    },
  });
});
