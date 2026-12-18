import { expect, test } from 'bun:test';
import { buildNoslopEnv } from './build-noslop-env.ts';

test("it gives noslop the sign-in of both model adapters and the App's keys", () => {
  const env = buildNoslopEnv(
    {
      path: '/usr/local/bin:/usr/bin',
      claudeToken: 'claude-token-4141',
      noslopApp: { id: '525252', privateKey: 'app-key', installationID: '636363' },
    },
    { noslopHome: '/data/home/noslop', codexHome: '/data/codex' },
  );

  expect(env).toStrictEqual({
    PATH: '/usr/local/bin:/usr/bin',
    HOME: '/data/home/noslop',
    CODEX_HOME: '/data/codex',
    CLAUDE_CODE_OAUTH_TOKEN: 'claude-token-4141',
    NOSLOP_GITHUB_APP_ID: '525252',
    NOSLOP_GITHUB_APP_PRIVATE_KEY: 'app-key',
    NOSLOP_GITHUB_APP_INSTALLATION_ID: '636363',
  });
});
