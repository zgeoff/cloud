import { expect, test } from 'bun:test';
import { parseInstallEnv } from './parse-install-env.ts';
import { buildMockInstallEnv } from './test-utils/build-mock-install-env.ts';

test('it reads each caller token, the Apps and the repos', () => {
  const parsed = parseInstallEnv(buildMockInstallEnv('/data'));

  expect(parsed).toStrictEqual({
    kind: 'ok',
    config: {
      dataFolder: '/data',
      port: 0,
      repos: ['acme/widgets', 'acme/gadgets'],
      path: '/usr/local/bin:/usr/bin:/bin',
      callerTokens: {
        owner: 'owner-token-1111',
        'lead-agent': 'lead-agent-token-2222',
        deploy: 'deploy-token-3333',
      },
      githubApp: { id: 424_242, privateKey: 'app-private-key-4444' },
      pathsToken: 'paths-token-5555',
      pepys: { url: 'http://127.0.0.1:9', token: 'quay-ingest-token' },
      atc: {
        url: 'http://127.0.0.1:9',
        token: 'atc-token-7777',
        skillsRoot: '/var/lib/boxxy-skills',
      },
      door: undefined,
      claudeToken: 'claude-token-6666',
      noslopApp: {
        id: '737373',
        privateKey: 'noslop-key',
        installationID: '818181',
      },
    },
  });
});

test.each([
  'BOXXY_OWNER_TOKEN',
  'BOXXY_LEAD_AGENT_TOKEN',
  'BOXXY_DEPLOY_TOKEN',
  'BOXXY_GITHUB_APP_PRIVATE_KEY',
  'BOXXY_PATHS_TOKEN',
  'BOXXY_ATC_URL',
  'BOXXY_ATC_TOKEN',
  'BOXXY_PEPYS_URL',
  'PEPYS_BOXXY_TOKEN',
  'BOXXY_ATC_SKILLS_ROOT',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'NOSLOP_GITHUB_APP_PRIVATE_KEY',
])('it refuses to start without %s, and names it', (variable) => {
  const parsed = parseInstallEnv(buildMockInstallEnv('/data', { [variable]: undefined }));

  expect(parsed).toStrictEqual({
    kind: 'refused',
    message: `the boxxy server can't start without these variables, which are missing or empty: ${variable}`,
  });
});

test('it names every missing variable in one message', () => {
  const parsed = parseInstallEnv(
    buildMockInstallEnv('/data', { BOXXY_DEPLOY_TOKEN: '', NOSLOP_GITHUB_APP_ID: undefined }),
  );

  expect(parsed).toStrictEqual({
    kind: 'refused',
    message:
      "the boxxy server can't start without these variables, which are missing or empty: BOXXY_DEPLOY_TOKEN, NOSLOP_GITHUB_APP_ID",
  });
});

test.each([
  ['BOXXY_PORT', 'eighty'],
  ['BOXXY_GITHUB_APP_ID', 'zgeoff-boxxy'],
  ['BOXXY_REPOS', 'acme/widgets,widgets'],
])('it refuses an unreadable %s without quoting it', (variable, value) => {
  const parsed = parseInstallEnv(buildMockInstallEnv('/data', { [variable]: value }));

  expect(parsed).toStrictEqual({
    kind: 'refused',
    message: `the boxxy server can't read these variables: ${variable}. Set BOXXY_PORT to a port, BOXXY_GITHUB_APP_ID to the App's number, and BOXXY_REPOS to owner/name pairs joined by commas. Set BOXXY_DOOR_PORT to a port and BOXXY_DOOR_PUBLIC_URL to the door's https address`,
  });
});

test('it reads the public door when both door variables are set', () => {
  const parsed = parseInstallEnv(
    buildMockInstallEnv('/data', {
      BOXXY_DOOR_PUBLIC_URL: 'https://boxxy.example.test',
      BOXXY_DOOR_PORT: '7411',
    }),
  );

  expect(parsed).toStrictEqual({
    kind: 'ok',
    config: {
      dataFolder: '/data',
      port: 0,
      repos: ['acme/widgets', 'acme/gadgets'],
      path: '/usr/local/bin:/usr/bin:/bin',
      callerTokens: {
        owner: 'owner-token-1111',
        'lead-agent': 'lead-agent-token-2222',
        deploy: 'deploy-token-3333',
      },
      githubApp: { id: 424_242, privateKey: 'app-private-key-4444' },
      pathsToken: 'paths-token-5555',
      pepys: { url: 'http://127.0.0.1:9', token: 'quay-ingest-token' },
      atc: {
        url: 'http://127.0.0.1:9',
        token: 'atc-token-7777',
        skillsRoot: '/var/lib/boxxy-skills',
      },
      door: { publicURL: 'https://boxxy.example.test', port: 7_411 },
      claudeToken: 'claude-token-6666',
      noslopApp: { id: '737373', privateKey: 'noslop-key', installationID: '818181' },
    },
  });
});

test('it refuses a door public URL that is not https without quoting it', () => {
  const parsed = parseInstallEnv(
    buildMockInstallEnv('/data', {
      BOXXY_DOOR_PUBLIC_URL: 'http://boxxy.example.test',
      BOXXY_DOOR_PORT: '7411',
    }),
  );

  expect(parsed).toStrictEqual({
    kind: 'refused',
    message: `the boxxy server can't read these variables: BOXXY_DOOR_PUBLIC_URL. Set BOXXY_PORT to a port, BOXXY_GITHUB_APP_ID to the App's number, and BOXXY_REPOS to owner/name pairs joined by commas. Set BOXXY_DOOR_PORT to a port and BOXXY_DOOR_PUBLIC_URL to the door's https address`,
  });
});

test('it reads a door public URL on a loopback host over http', () => {
  const parsed = parseInstallEnv(
    buildMockInstallEnv('/data', {
      BOXXY_DOOR_PUBLIC_URL: 'http://127.0.0.1:7411',
      BOXXY_DOOR_PORT: '7411',
    }),
  );

  expect(parsed).toStrictEqual({
    kind: 'ok',
    config: {
      dataFolder: '/data',
      port: 0,
      repos: ['acme/widgets', 'acme/gadgets'],
      path: '/usr/local/bin:/usr/bin:/bin',
      callerTokens: {
        owner: 'owner-token-1111',
        'lead-agent': 'lead-agent-token-2222',
        deploy: 'deploy-token-3333',
      },
      githubApp: { id: 424_242, privateKey: 'app-private-key-4444' },
      pathsToken: 'paths-token-5555',
      pepys: { url: 'http://127.0.0.1:9', token: 'quay-ingest-token' },
      atc: {
        url: 'http://127.0.0.1:9',
        token: 'atc-token-7777',
        skillsRoot: '/var/lib/boxxy-skills',
      },
      door: { publicURL: 'http://127.0.0.1:7411', port: 7_411 },
      claudeToken: 'claude-token-6666',
      noslopApp: { id: '737373', privateKey: 'noslop-key', installationID: '818181' },
    },
  });
});

test('it names the door variable that is missing when only one is set', () => {
  const parsed = parseInstallEnv(buildMockInstallEnv('/data', { BOXXY_DOOR_PORT: '7411' }));

  expect(parsed).toStrictEqual({
    kind: 'refused',
    message:
      "the boxxy server can't start without these variables, which are missing or empty: BOXXY_DOOR_PUBLIC_URL",
  });
});

test.each([
  ['BOXXY_DOOR_PORT', 'eighty'],
  ['BOXXY_DOOR_PUBLIC_URL', 'not a url'],
])('it refuses an unreadable %s without quoting it', (variable, value) => {
  const parsed = parseInstallEnv(
    buildMockInstallEnv('/data', {
      BOXXY_DOOR_PUBLIC_URL: 'https://boxxy.example.test',
      BOXXY_DOOR_PORT: '7411',
      [variable]: value,
    }),
  );

  expect(parsed).toStrictEqual({
    kind: 'refused',
    message: `the boxxy server can't read these variables: ${variable}. Set BOXXY_PORT to a port, BOXXY_GITHUB_APP_ID to the App's number, and BOXXY_REPOS to owner/name pairs joined by commas. Set BOXXY_DOOR_PORT to a port and BOXXY_DOOR_PUBLIC_URL to the door's https address`,
  });
});
