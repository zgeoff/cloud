import { expect, test } from 'bun:test';
import { output } from '@pulumi/pulumi';
import { buildBoxxyEnv } from './build-boxxy-env.ts';

test.each([
  { active: true, url: 'http://pepys-ingest.pepys.svc.cluster.local:8080' },
  { active: false, url: 'disabled' },
])('it sets the Pepys destination to $url and supplies the other server inputs', (row) => {
  const owner = output('owner-token');
  const leadAgent = output('lead-agent-token');
  const deploy = output('deploy-token');
  const claudeToken = output('claude-token');
  const appID = output('424242');
  const privateKey = output('app-key');
  const pathsToken = output('paths-token');
  const pepysToken = output('quay-ingest-token');
  const atcToken = output('atc-token');
  const noslopID = output('737373');
  const noslopKey = output('noslop-key');
  const installationID = output('818181');

  const env = buildBoxxyEnv(
    {
      config: {
        image: 'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:abc',
        tailnetHostname: 'boxxy-api.geoff.cloud',
        repos: ['acme/widgets', 'acme/gadgets'],
      },
      secrets: {
        callerTokens: { owner, leadAgent, deploy },
        claudeToken,
        githubApp: { appID, privateKey },
        pathsToken,
        atcToken,
        pepysToken,
        noslopApp: { appID: noslopID, privateKey: noslopKey, installationID },
      },
    },
    row.active,
  );

  expect(env).toStrictEqual({
    BOXXY_REPOS: 'acme/widgets,acme/gadgets',
    BOXXY_OWNER_TOKEN: owner,
    BOXXY_LEAD_AGENT_TOKEN: leadAgent,
    BOXXY_DEPLOY_TOKEN: deploy,
    BOXXY_GITHUB_APP_ID: appID,
    BOXXY_GITHUB_APP_PRIVATE_KEY: privateKey,
    BOXXY_PATHS_TOKEN: pathsToken,
    BOXXY_PEPYS_URL: row.url,
    PEPYS_BOXXY_TOKEN: pepysToken,
    BOXXY_ATC_TOKEN: atcToken,
    CLAUDE_CODE_OAUTH_TOKEN: claudeToken,
    NOSLOP_GITHUB_APP_ID: noslopID,
    NOSLOP_GITHUB_APP_PRIVATE_KEY: noslopKey,
    NOSLOP_GITHUB_APP_INSTALLATION_ID: installationID,
  });
});
