import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { buildBoxxyEnv } from './build-boxxy-env.ts';

test.each([
  {
    active: true,
    url: 'http://pepys-ingest.pepys.svc.cluster.local:8080',
    apiURL: 'http://pepys-host.pepys.svc.cluster.local:8081',
  },
  { active: false, url: 'disabled', apiURL: 'disabled' },
])(
  'it sets the Pepys destinations to $url and $apiURL and includes the alert feed credentials only when supplied',
  (row) => {
    const owner = output('owner-token');
    const leadAgent = output('lead-agent-token');
    const deploy = output('deploy-token');
    const appID = output('424242');
    const privateKey = output('app-key');
    const readClientID = output('Iv23liOrchardApp');
    const readInstallationID = output('81234567');
    const readKey = output('read-app-key');
    const pepysToken = output('quay-ingest-token');
    const atcToken = output('atc-token');
    const noslopID = output('737373');
    const noslopKey = output('noslop-key');
    const installationID = output('818181');
    const impdToken = output('impd-token');
    const grafanaToken = output('grafana-viewer-token');
    const boxxyToken = output('boxxy-feed-token');

    const alertFeed = row.active
      ? { grafana: { url: 'http://grafana.example.test', token: grafanaToken }, boxxyToken }
      : undefined;

    const env = buildBoxxyEnv(
      {
        config: {
          image: 'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:abc',
          tailnetHostname: 'boxxy-api.geoff.cloud',
          repos: ['acme/widgets', 'acme/gadgets'],
          impCallers: [],
        },
        secrets: {
          callerTokens: { owner, leadAgent, deploy },
          githubApp: { appID, privateKey },
          readApp: {
            clientID: readClientID,
            installationID: readInstallationID,
            privateKey: readKey,
          },
          atcToken,
          pepysToken,
          noslopApp: { appID: noslopID, privateKey: noslopKey, installationID },
        },
      },
      row.active,
      impdToken,
      alertFeed,
    );

    expect(env).toStrictEqual({
      BOXXY_REPOS: 'acme/widgets,acme/gadgets',
      BOXXY_OWNER_TOKEN: owner,
      BOXXY_LEAD_AGENT_TOKEN: leadAgent,
      BOXXY_DEPLOY_TOKEN: deploy,
      BOXXY_GITHUB_APP_ID: appID,
      BOXXY_GITHUB_APP_PRIVATE_KEY: privateKey,
      BOXXY_READ_APP_CLIENT_ID: readClientID,
      BOXXY_READ_APP_INSTALLATION_ID: readInstallationID,
      BOXXY_READ_APP_PRIVATE_KEY: readKey,
      BOXXY_PEPYS_URL: row.url,
      BOXXY_PEPYS_API_URL: row.apiURL,
      PEPYS_BOXXY_TOKEN: pepysToken,
      BOXXY_ATC_TOKEN: atcToken,
      NOSLOP_GITHUB_APP_ID: noslopID,
      NOSLOP_GITHUB_APP_PRIVATE_KEY: noslopKey,
      NOSLOP_GITHUB_APP_INSTALLATION_ID: installationID,
      BOXXY_IMPD_URL: 'https://dash.impz.geoff.cloud',
      BOXXY_IMPD_TOKEN: impdToken,
      ...(row.active
        ? {
            BOXXY_ALERT_FEED_GRAFANA_URL: 'http://grafana.example.test',
            BOXXY_ALERT_FEED_GRAFANA_TOKEN: grafanaToken,
            BOXXY_ALERT_FEED_TOKEN: boxxyToken,
          }
        : {}),
    });
  },
);

test('it sets the public door variables when stack config boxxy.publicDoor is set, and none when it is unset', () => {
  const secrets = {
    callerTokens: { owner: output('o'), leadAgent: output('l'), deploy: output('d') },
    githubApp: { appID: output('1'), privateKey: output('k') },
    readApp: { clientID: output('r'), installationID: output('4'), privateKey: output('rk') },
    atcToken: output('a'),
    pepysToken: output('q'),
    noslopApp: { appID: output('2'), privateKey: output('nk'), installationID: output('3') },
  };

  const base = {
    image: 'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:abc',
    tailnetHostname: 'boxxy-api.geoff.cloud',
    repos: ['acme/widgets'],
    impCallers: [],
  };

  const open = buildBoxxyEnv(
    { config: { ...base, publicDoor: { hostname: 'boxxy.geoff.cloud' } }, secrets },
    false,
    output('t'),
  );

  const closed = buildBoxxyEnv({ config: base, secrets }, false, output('t'));

  expect({
    open: [open['BOXXY_DOOR_PUBLIC_URL'], open['BOXXY_DOOR_PORT']],
    closed: Object.keys(closed).filter((name) => name.startsWith('BOXXY_DOOR_')),
  }).toStrictEqual({ open: ['https://boxxy.geoff.cloud', '8092'], closed: [] });
});
