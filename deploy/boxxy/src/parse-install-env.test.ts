import { expect, test } from 'bun:test';
import { parseInstallEnv } from './parse-install-env.ts';
import { buildMockInstallEnv } from './test-utils/build-mock-install-env.ts';
import { stubReadApp } from './test-utils/stub-read-app.ts';

test('it reads each caller token, the Apps, the read App and the repos', () => {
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
      readApp: {
        clientID: 'Iv23liStubReadApp',
        installationID: '91234567',
        privateKey: stubReadApp.privateKeyPEM,
      },
      pepys: {
        url: 'http://127.0.0.1:9',
        apiURL: 'http://127.0.0.1:9',
        token: 'quay-ingest-token',
      },
      atc: {
        url: 'http://127.0.0.1:9',
        token: 'atc-token-7777',
        skillsRoot: '/var/lib/boxxy-skills',
      },
      door: undefined,
      impDoor: {
        audience: 'boxxy.imp.example',
        issuers: [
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
        ],
        imps: [],
      },
      impd: { url: 'https://impd.example.test', token: 'impd-token-8888' },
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
  'BOXXY_READ_APP_CLIENT_ID',
  'BOXXY_READ_APP_INSTALLATION_ID',
  'BOXXY_READ_APP_PRIVATE_KEY',
  'BOXXY_ATC_URL',
  'BOXXY_ATC_TOKEN',
  'BOXXY_PEPYS_URL',
  'BOXXY_PEPYS_API_URL',
  'PEPYS_BOXXY_TOKEN',
  'BOXXY_ATC_SKILLS_ROOT',
  'NOSLOP_GITHUB_APP_PRIVATE_KEY',
  'BOXXY_IMPD_URL',
  'BOXXY_IMPD_TOKEN',
  'BOXXY_IMP_AUDIENCE',
  'BOXXY_IMP_ISSUERS',
  'BOXXY_IMP_CALLERS',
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
    message: `the boxxy server can't read these variables: ${variable}. Set BOXXY_PORT to a port, BOXXY_GITHUB_APP_ID to the App's number, and BOXXY_REPOS to owner/name pairs joined by commas. Set BOXXY_DOOR_PORT to a port and BOXXY_DOOR_PUBLIC_URL to the door's https origin, with no path. Set BOXXY_IMPD_URL to impd's https origin, with no path. Set BOXXY_IMP_ISSUERS to a JSON list of one or more impd trust documents, and BOXXY_IMP_CALLERS to a JSON list of { issuer, id, caller } entries whose caller is never owner`,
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
      readApp: {
        clientID: 'Iv23liStubReadApp',
        installationID: '91234567',
        privateKey: stubReadApp.privateKeyPEM,
      },
      pepys: {
        url: 'http://127.0.0.1:9',
        apiURL: 'http://127.0.0.1:9',
        token: 'quay-ingest-token',
      },
      atc: {
        url: 'http://127.0.0.1:9',
        token: 'atc-token-7777',
        skillsRoot: '/var/lib/boxxy-skills',
      },
      door: { publicURL: 'https://boxxy.example.test', port: 7_411 },
      impDoor: {
        audience: 'boxxy.imp.example',
        issuers: [expect.any(Object)],
        imps: [],
      },
      impd: { url: 'https://impd.example.test', token: 'impd-token-8888' },
      noslopApp: { id: '737373', privateKey: 'noslop-key', installationID: '818181' },
    },
  });
});

test.each([
  ['http', 'http://boxxy.example.test'],
  ['http on a loopback host', 'http://127.0.0.1:7411'],
  ['a path', 'https://boxxy.example.test/private'],
  ['a query', 'https://boxxy.example.test/?next=1'],
  ['a fragment', 'https://boxxy.example.test/#top'],
  ['a sign-in', 'https://user:secret-9999@boxxy.example.test'],
  ['text that is no URL', 'not a url at all'],
])('it refuses a door public URL with %s, naming the variable and not its value', (_, value) => {
  const parsed = parseInstallEnv(
    buildMockInstallEnv('/data', { BOXXY_DOOR_PUBLIC_URL: value, BOXXY_DOOR_PORT: '7411' }),
  );

  expect(parsed).toStrictEqual({
    kind: 'refused',
    message: `the boxxy server can't read these variables: BOXXY_DOOR_PUBLIC_URL. Set BOXXY_PORT to a port, BOXXY_GITHUB_APP_ID to the App's number, and BOXXY_REPOS to owner/name pairs joined by commas. Set BOXXY_DOOR_PORT to a port and BOXXY_DOOR_PUBLIC_URL to the door's https origin, with no path. Set BOXXY_IMPD_URL to impd's https origin, with no path. Set BOXXY_IMP_ISSUERS to a JSON list of one or more impd trust documents, and BOXXY_IMP_CALLERS to a JSON list of { issuer, id, caller } entries whose caller is never owner`,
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
    message: `the boxxy server can't read these variables: ${variable}. Set BOXXY_PORT to a port, BOXXY_GITHUB_APP_ID to the App's number, and BOXXY_REPOS to owner/name pairs joined by commas. Set BOXXY_DOOR_PORT to a port and BOXXY_DOOR_PUBLIC_URL to the door's https origin, with no path. Set BOXXY_IMPD_URL to impd's https origin, with no path. Set BOXXY_IMP_ISSUERS to a JSON list of one or more impd trust documents, and BOXXY_IMP_CALLERS to a JSON list of { issuer, id, caller } entries whose caller is never owner`,
  });
});

test('it reads each listed imp and the caller it gets', () => {
  const parsed = parseInstallEnv(
    buildMockInstallEnv('/data', {
      BOXXY_IMP_CALLERS: JSON.stringify([
        { issuer: 'imp-host-test', id: 'imp-0001', caller: 'lead-agent' },
      ]),
    }),
  );

  expect(parsed.kind === 'ok' ? parsed.config.impDoor : parsed).toStrictEqual({
    audience: 'boxxy.imp.example',
    issuers: [expect.any(Object)],
    imps: [{ issuer: 'imp-host-test', id: 'imp-0001', caller: 'lead-agent' }],
  });
});

test.each([
  ['BOXXY_IMP_ISSUERS', 'text that is not JSON', 'not { json'],
  ['BOXXY_IMP_ISSUERS', 'an empty list', '[]'],
  ['BOXXY_IMP_ISSUERS', 'a list of strings', '["imp-host-test"]'],
  ['BOXXY_IMP_ISSUERS', 'one document alone, not in a list', '{"issuer":"imp-host-test"}'],
  ['BOXXY_IMP_CALLERS', 'text that is not JSON', 'not { json'],
  [
    'BOXXY_IMP_CALLERS',
    'an imp mapped to owner',
    '[{"issuer":"imp-host-test","id":"imp-0001","caller":"owner"}]',
  ],
  ['BOXXY_IMP_CALLERS', 'an imp with no id', '[{"issuer":"imp-host-test","caller":"lead-agent"}]'],
  [
    'BOXXY_IMP_CALLERS',
    'an imp listed by its name',
    '[{"issuer":"imp-host-test","id":"imp-0001","name":"lead","caller":"lead-agent"}]',
  ],
])('it refuses %s holding %s, naming the variable', (variable, _, value) => {
  const parsed = parseInstallEnv(buildMockInstallEnv('/data', { [variable]: value }));

  expect(parsed).toStrictEqual({
    kind: 'refused',
    message: `the boxxy server can't read these variables: ${variable}. Set BOXXY_PORT to a port, BOXXY_GITHUB_APP_ID to the App's number, and BOXXY_REPOS to owner/name pairs joined by commas. Set BOXXY_DOOR_PORT to a port and BOXXY_DOOR_PUBLIC_URL to the door's https origin, with no path. Set BOXXY_IMPD_URL to impd's https origin, with no path. Set BOXXY_IMP_ISSUERS to a JSON list of one or more impd trust documents, and BOXXY_IMP_CALLERS to a JSON list of { issuer, id, caller } entries whose caller is never owner`,
  });
});

test.each([
  ['is no URL', 'impd.example.test'],
  ['uses http', 'http://impd.example.test'],
  ['has a path', 'https://impd.example.test/rpc'],
  ['carries a sign-in', 'https://user@impd.example.test'],
])('it refuses an impd address that %s, and quotes neither it nor the token', (_, value) => {
  const parsed = parseInstallEnv(buildMockInstallEnv('/data', { BOXXY_IMPD_URL: value }));

  expect(parsed).toStrictEqual({
    kind: 'refused',
    message: `the boxxy server can't read these variables: BOXXY_IMPD_URL. Set BOXXY_PORT to a port, BOXXY_GITHUB_APP_ID to the App's number, and BOXXY_REPOS to owner/name pairs joined by commas. Set BOXXY_DOOR_PORT to a port and BOXXY_DOOR_PUBLIC_URL to the door's https origin, with no path. Set BOXXY_IMPD_URL to impd's https origin, with no path. Set BOXXY_IMP_ISSUERS to a JSON list of one or more impd trust documents, and BOXXY_IMP_CALLERS to a JSON list of { issuer, id, caller } entries whose caller is never owner`,
  });
});

test('it reads the alert feed settings together', () => {
  const parsed = parseInstallEnv(
    buildMockInstallEnv('/data', {
      BOXXY_PORT: '8080',
      BOXXY_ALERT_FEED_GRAFANA_URL: 'http://grafana.example.test:8000/ ',
      BOXXY_ALERT_FEED_GRAFANA_TOKEN: 'grafana-viewer',
      BOXXY_ALERT_FEED_TOKEN: 'boxxy-feed',
    }),
  );

  expect(parsed.kind === 'ok' ? parsed.config.alertFeed : parsed).toStrictEqual({
    grafana: { url: 'http://grafana.example.test:8000', token: 'grafana-viewer' },
    boxxyToken: 'boxxy-feed',
  });
});

test('it refuses a partially configured alert feed without quoting the token', () => {
  const parsed = parseInstallEnv(
    buildMockInstallEnv('/data', { BOXXY_ALERT_FEED_TOKEN: 'boxxy-feed' }),
  );

  expect(parsed).toStrictEqual({
    kind: 'refused',
    message:
      "the boxxy server can't start without these variables, which are missing or empty: BOXXY_ALERT_FEED_GRAFANA_URL, BOXXY_ALERT_FEED_GRAFANA_TOKEN",
  });
});

test.each([
  { port: '0', url: 'http://grafana.example.test' },
  { port: '8080', url: 'http://grafana.example.test/private' },
])('it refuses an alert feed with port $port or origin $url', ({ port, url }) => {
  const parsed = parseInstallEnv(
    buildMockInstallEnv('/data', {
      BOXXY_PORT: port,
      BOXXY_ALERT_FEED_GRAFANA_URL: url,
      BOXXY_ALERT_FEED_GRAFANA_TOKEN: 'grafana-viewer',
      BOXXY_ALERT_FEED_TOKEN: 'boxxy-feed',
    }),
  );

  expect(parsed).toStrictEqual({
    kind: 'refused',
    message:
      "the boxxy alert feed needs BOXXY_PORT set to a fixed port and BOXXY_ALERT_FEED_GRAFANA_URL set to Grafana's HTTP or HTTPS origin",
  });
});
