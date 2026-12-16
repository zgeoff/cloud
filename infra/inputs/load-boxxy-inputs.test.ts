import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { isSecret, secret } from '@pulumi/pulumi';
import invariant from 'tiny-invariant';
import { buildStubConfig } from '../src/test-utils/build-stub-config.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { loadBoxxyInputs } from './load-boxxy-inputs.ts';

function setupTest() {
  const boxxy = {
    image:
      'ghcr.io/zgeoff/cloud-boxxy:0123456@sha256:4444444444444444444444444444444444444444444444444444444444444444',
    tailnetHostname: 'boxxy-api.geoff.cloud',
    repos: ['acme/widgets'],
  };

  // the boxxy App's key is made here, so the repo holds no private key
  const appKey = generateKeyPairSync('rsa', {
    modulusLength: 1024,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).privateKey;

  const env = {
    BOXXY_OWNER_TOKEN: 'owner-token-for-tests',
    BOXXY_LEAD_AGENT_TOKEN: 'lead-agent-token-for-tests',
    BOXXY_DEPLOY_TOKEN: 'deploy-token-for-tests',
    BOXXY_CLAUDE_TOKEN: 'claude-token-for-tests',
    BOXXY_GITHUB_APP_ID: '424242',
    BOXXY_GITHUB_APP_PRIVATE_KEY: appKey,
    ZGEOFF_AGENTS_GITHUB_APP_CLIENT_ID: 'Iv23liOrchardApp\n',
    ZGEOFF_AGENTS_GITHUB_APP_INSTALLATION_ID: ' 81234567',
    ZGEOFF_AGENTS_GITHUB_APP_PRIVATE_KEY: `${appKey}\n`,
    PEPYS_BOXXY_TOKEN: 'quay-ingest-token',
    BOXXY_ATC_TOKEN: 'atc-token-for-tests',
    NOSLOP_GITHUB_APP_ID: '737373',
    NOSLOP_GITHUB_APP_PRIVATE_KEY: 'noslop-key-for-tests',
    NOSLOP_GITHUB_APP_INSTALLATION_ID: '818181',
    GHCR_PULL_USERNAME: 'octo-puller',
    GHCR_PULL_TOKEN: 'ghp_fake0token0for0tests0only0000000000',
  };

  const backupVariables = {
    BOXXY_RESTIC_PASSWORD: 'p'.repeat(32),
    BOXXY_R2_ACCESS_KEY_ID: 'a'.repeat(32),
    BOXXY_R2_SECRET_ACCESS_KEY: 's'.repeat(64),
    BOXXY_R2_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com',
    BOXXY_R2_BUCKET: 'backups',
  };

  const backupImage = {
    reference:
      'ghcr.io/zgeoff/atc-gateway-backup:1.0.0@sha256:5555555555555555555555555555555555555555555555555555555555555555',
    pullCredential: {
      username: 'octo-puller',
      token: secret('ghp_fake0token0for0tests0only0000000000'),
    },
  };

  return { boxxy, appKey, env, backupVariables, backupImage };
}

test('it returns nothing while the stack config leaves boxxy out', () => {
  const ctx = setupTest();

  expect(loadBoxxyInputs(buildStubConfig({}), ctx.env, undefined)).toStrictEqual({});
});

test("it returns the config, the pull credential and every secret by its use when boxxy is set, the read App's values trimmed", async () => {
  const ctx = setupTest();

  const inputs = loadBoxxyInputs(
    buildStubConfig({ boxxy: JSON.stringify(ctx.boxxy) }),
    ctx.env,
    undefined,
  );

  invariant(inputs.boxxy);

  const secrets = inputs.boxxy.secrets;

  const values = await Promise.all(
    [
      secrets.callerTokens.owner,
      secrets.callerTokens.leadAgent,
      secrets.callerTokens.deploy,
      secrets.claudeToken,
      secrets.githubApp.appID,
      secrets.githubApp.privateKey,
      secrets.readApp.clientID,
      secrets.readApp.installationID,
      secrets.readApp.privateKey,
      secrets.atcToken,
      secrets.pepysToken,
      secrets.noslopApp.appID,
      secrets.noslopApp.privateKey,
      secrets.noslopApp.installationID,
    ].map(async (value) => ({
      value: await resolveOutput(value),
      isSecret: await isSecret(value),
    })),
  );

  expect({
    config: inputs.boxxy.config,
    username: inputs.boxxy.pullCredential.username,
    backup: inputs.boxxy.backup,
    values,
  }).toStrictEqual({
    config: { ...ctx.boxxy, impCallers: [] },
    username: 'octo-puller',
    backup: undefined,
    values: [
      { value: 'owner-token-for-tests', isSecret: true },
      { value: 'lead-agent-token-for-tests', isSecret: true },
      { value: 'deploy-token-for-tests', isSecret: true },
      { value: 'claude-token-for-tests', isSecret: true },
      { value: '424242', isSecret: true },
      { value: ctx.appKey, isSecret: true },
      { value: 'Iv23liOrchardApp', isSecret: true },
      { value: '81234567', isSecret: true },
      { value: ctx.appKey.trimEnd(), isSecret: true },
      { value: 'atc-token-for-tests', isSecret: true },
      { value: 'quay-ingest-token', isSecret: true },
      { value: '737373', isSecret: true },
      { value: 'noslop-key-for-tests', isSecret: true },
      { value: '818181', isSecret: true },
    ],
  });
});

test.each([
  'BOXXY_OWNER_TOKEN',
  'BOXXY_LEAD_AGENT_TOKEN',
  'BOXXY_DEPLOY_TOKEN',
  'BOXXY_CLAUDE_TOKEN',
  'BOXXY_GITHUB_APP_ID',
  'BOXXY_GITHUB_APP_PRIVATE_KEY',
  'ZGEOFF_AGENTS_GITHUB_APP_CLIENT_ID',
  'ZGEOFF_AGENTS_GITHUB_APP_INSTALLATION_ID',
  'ZGEOFF_AGENTS_GITHUB_APP_PRIVATE_KEY',
  'BOXXY_ATC_TOKEN',
  'PEPYS_BOXXY_TOKEN',
  'NOSLOP_GITHUB_APP_ID',
  'NOSLOP_GITHUB_APP_PRIVATE_KEY',
  'NOSLOP_GITHUB_APP_INSTALLATION_ID',
])('it refuses boxxy without %s', (variable) => {
  const ctx = setupTest();
  const stackConfig = buildStubConfig({ boxxy: JSON.stringify(ctx.boxxy) });

  expect(() => loadBoxxyInputs(stackConfig, { ...ctx.env, [variable]: '' }, undefined)).toThrow(
    `${variable} is blank; the boxxy server needs it while stack config "boxxy" is set`,
  );
});

test('it refuses two callers that share a token', () => {
  const ctx = setupTest();
  const stackConfig = buildStubConfig({ boxxy: JSON.stringify(ctx.boxxy) });
  const env = { ...ctx.env, BOXXY_DEPLOY_TOKEN: 'owner-token-for-tests' };

  expect(() => loadBoxxyInputs(stackConfig, env, undefined)).toThrow(
    'BOXXY_OWNER_TOKEN, BOXXY_LEAD_AGENT_TOKEN and BOXXY_DEPLOY_TOKEN must each hold a token of its own',
  );
});

test("it refuses an App ID that isn't a number", () => {
  const ctx = setupTest();
  const stackConfig = buildStubConfig({ boxxy: JSON.stringify(ctx.boxxy) });
  const env = { ...ctx.env, BOXXY_GITHUB_APP_ID: 'Iv23client' };

  expect(() => loadBoxxyInputs(stackConfig, env, undefined)).toThrow(
    "BOXXY_GITHUB_APP_ID must be the App's numeric ID",
  );
});

test("it refuses an App key that isn't an RSA key in PEM form", () => {
  const ctx = setupTest();
  const stackConfig = buildStubConfig({ boxxy: JSON.stringify(ctx.boxxy) });
  const env = { ...ctx.env, BOXXY_GITHUB_APP_PRIVATE_KEY: 'not-a-key' };

  expect(() => loadBoxxyInputs(stackConfig, env, undefined)).toThrow(
    "BOXXY_GITHUB_APP_PRIVATE_KEY must be the App's RSA private key, in PEM form",
  );
});

test('it refuses an image without a digest', () => {
  const ctx = setupTest();
  const boxxy = { ...ctx.boxxy, image: 'ghcr.io/zgeoff/cloud-boxxy:0123456' };

  expect(() =>
    loadBoxxyInputs(buildStubConfig({ boxxy: JSON.stringify(boxxy) }), ctx.env, undefined),
  ).toThrow('stack config "boxxy.image"');
});

test('it refuses a tailnet host name outside geoff.cloud', () => {
  const ctx = setupTest();
  const boxxy = { ...ctx.boxxy, tailnetHostname: 'boxxy.example.com' };

  expect(() =>
    loadBoxxyInputs(buildStubConfig({ boxxy: JSON.stringify(boxxy) }), ctx.env, undefined),
  ).toThrow('stack config "boxxy.tailnetHostname" must name a host under geoff.cloud');
});

test('it refuses a tailnet host name that the exposure registry does not keep on the tailnet', () => {
  const ctx = setupTest();
  const boxxy = { ...ctx.boxxy, tailnetHostname: 'boxxy-unlisted.geoff.cloud' };

  expect(() =>
    loadBoxxyInputs(buildStubConfig({ boxxy: JSON.stringify(boxxy) }), ctx.env, undefined),
  ).toThrow(
    'stack config "boxxy.tailnetHostname" needs a tailnet-hostname entry for boxxy-unlisted.geoff.cloud in packages/topology/exposure.json',
  );
});

test('it reads the public door hostname, and leaves the door out while it is unset', () => {
  const ctx = setupTest();
  const publicDoor = { hostname: 'boxxy.geoff.cloud' };

  const open = loadBoxxyInputs(
    buildStubConfig({ boxxy: JSON.stringify({ ...ctx.boxxy, publicDoor }) }),
    ctx.env,
    undefined,
  );

  const closed = loadBoxxyInputs(
    buildStubConfig({ boxxy: JSON.stringify(ctx.boxxy) }),
    ctx.env,
    undefined,
  );

  expect({
    open: open.boxxy?.config.publicDoor,
    closed: closed.boxxy?.config.publicDoor,
  }).toStrictEqual({ open: publicDoor, closed: undefined });
});

test.each([
  ['names a host outside geoff.cloud', 'boxxy.example.com'],
  ['names no host', undefined],
])('it refuses a public door that %s', (_reason: string, hostname: string | undefined) => {
  const ctx = setupTest();
  const boxxy = { ...ctx.boxxy, publicDoor: { hostname } };

  expect(() =>
    loadBoxxyInputs(buildStubConfig({ boxxy: JSON.stringify(boxxy) }), ctx.env, undefined),
  ).toThrow('stack config "boxxy.publicDoor.hostname" must name a host under geoff.cloud');
});

test.each([
  ["the server's tailnet name", 'boxxy-api.geoff.cloud'],
  ["the file drop's name", 'files.geoff.cloud'],
])('it refuses a public door on %s', (_reason: string, hostname: string) => {
  const ctx = setupTest();
  const boxxy = { ...ctx.boxxy, publicDoor: { hostname } };

  expect(() =>
    loadBoxxyInputs(buildStubConfig({ boxxy: JSON.stringify(boxxy) }), ctx.env, undefined),
  ).toThrow(
    `stack config "boxxy.publicDoor.hostname" needs the boxxy-door tunnel-hostname entry for ${hostname} in packages/topology/exposure.json`,
  );
});

test('it refuses a repo that is not owner/name', () => {
  const ctx = setupTest();
  const boxxy = { ...ctx.boxxy, repos: ['widgets'] };

  expect(() =>
    loadBoxxyInputs(buildStubConfig({ boxxy: JSON.stringify(boxxy) }), ctx.env, undefined),
  ).toThrow('a repo as owner/name');
});

test('it reads each imp the imp door names', () => {
  const ctx = setupTest();
  const impCallers = [{ issuer: 'imp-host-a', id: 'imp-0001', caller: 'lead-agent' }];
  const boxxy = { ...ctx.boxxy, impCallers };

  const inputs = loadBoxxyInputs(
    buildStubConfig({ boxxy: JSON.stringify(boxxy) }),
    ctx.env,
    undefined,
  );

  expect(inputs.boxxy?.config.impCallers).toStrictEqual(impCallers);
});

test.each([
  [
    'an imp mapped to owner',
    { issuer: 'imp-host-a', id: 'imp-0001', caller: 'owner' },
    'stack config "boxxy.impCallers.0.caller" never names owner: only the owner token and a passkey sign-in act as owner',
  ],
  [
    'an imp with no id',
    { issuer: 'imp-host-a', caller: 'lead-agent' },
    'stack config "boxxy.impCallers.0.id"',
  ],
  [
    'an imp with no issuer',
    { id: 'imp-0001', caller: 'lead-agent' },
    'stack config "boxxy.impCallers.0.issuer"',
  ],
  [
    'an imp listed by its name',
    {
      issuer: 'imp-host-a',
      id: 'imp-0001',
      name: 'lead',
      caller: 'lead-agent',
    },
    'name',
  ],
])('it refuses %s in the imp list, naming the field', (_, entry, message) => {
  const ctx = setupTest();
  const boxxy = { ...ctx.boxxy, impCallers: [entry] };

  expect(() =>
    loadBoxxyInputs(buildStubConfig({ boxxy: JSON.stringify(boxxy) }), ctx.env, undefined),
  ).toThrow(message);
});

test('it refuses an imp listed twice, naming the second entry', () => {
  const ctx = setupTest();

  const impCallers = [
    { issuer: 'imp-host-a', id: 'imp-0001', caller: 'lead-agent' },
    { issuer: 'imp-host-a', id: 'imp-0001', caller: 'build-agent' },
  ];

  const boxxy = { ...ctx.boxxy, impCallers };

  expect(() =>
    loadBoxxyInputs(buildStubConfig({ boxxy: JSON.stringify(boxxy) }), ctx.env, undefined),
  ).toThrow(
    'stack config "boxxy.impCallers.1" lists the imp imp-host-a/imp-0001 twice; give each imp one entry',
  );
});

test("it refuses a key of v1's configuration, which the server no longer takes", () => {
  const ctx = setupTest();
  const boxxy = { ...ctx.boxxy, spawn: { target: 'target-for-tests' } };

  expect(() =>
    loadBoxxyInputs(buildStubConfig({ boxxy: JSON.stringify(boxxy) }), ctx.env, undefined),
  ).toThrow('spawn');
});

test('it adds the backup in the backup image when every backup variable is set', async () => {
  const ctx = setupTest();
  const stackConfig = buildStubConfig({ boxxy: JSON.stringify(ctx.boxxy) });
  const env = { ...ctx.env, ...ctx.backupVariables };
  const inputs = loadBoxxyInputs(stackConfig, env, ctx.backupImage);

  invariant(inputs.boxxy?.backup);

  const repository = await resolveOutput(inputs.boxxy.backup.secrets.repository);

  expect({ image: inputs.boxxy.backup.image, repository }).toStrictEqual({
    image: ctx.backupImage.reference,
    repository: 's3:https://0123456789abcdef.r2.cloudflarestorage.com/backups/boxxy',
  });
});

test('it refuses the backup variables without the backup image', () => {
  const ctx = setupTest();
  const stackConfig = buildStubConfig({ boxxy: JSON.stringify(ctx.boxxy) });
  const env = { ...ctx.env, ...ctx.backupVariables };

  expect(() => loadBoxxyInputs(stackConfig, env, undefined)).toThrow(
    'the boxxy backup runs in stack config "atcGateway.backupImage", which is unset: set atcGateway, or unset the BOXXY backup variables',
  );
});
