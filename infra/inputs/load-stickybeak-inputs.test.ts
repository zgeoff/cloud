import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { isSecret } from '@pulumi/pulumi';
import invariant from 'tiny-invariant';
import { buildStubConfig } from '../src/test-utils/build-stub-config.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { loadStickybeakInputs } from './load-stickybeak-inputs.ts';

function setupTest() {
  const stickybeak = {
    image:
      'ghcr.io/zgeoff/stickybeak:0.1.0@sha256:4444444444444444444444444444444444444444444444444444444444444444',
    machineImage:
      'ghcr.io/zgeoff/stickybeak-machine:0.1.0@sha256:5555555555555555555555555555555555555555555555555555555555555555',
    hostname: 'stickybeak.geoff.cloud',
    repos: [{ name: 'acme/widgets' }, { name: 'acme/gears', secrets: ['nixie-model'] }],
  };

  // the App's key is made here, so the repo holds no private key
  const appKey = generateKeyPairSync('rsa', {
    modulusLength: 1024,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).privateKey;

  const env = {
    STICKYBEAK_GITHUB_APP_CLIENT_ID: 'Iv23liOrchardApp\n',
    STICKYBEAK_GITHUB_APP_PRIVATE_KEY: appKey,
    STICKYBEAK_GITHUB_WEBHOOK_SECRET: 'webhook-secret-for-tests\n',
    STICKYBEAK_IMPD_TOKEN: 'imp_previews-token-for-tests\n',
    STICKYBEAK_OWNER_TOKEN: 'owner-token-for-tests',
    STICKYBEAK_AGENT_TOKEN: 'agent-token-for-tests\n',
  };

  return { stickybeak, appKey, env };
}

test('it returns nothing while the stack config leaves stickybeak out', () => {
  const ctx = setupTest();

  expect(loadStickybeakInputs(buildStubConfig({}), ctx.env)).toStrictEqual({});
});

test('it returns the config, and each secret trimmed, with the SHA-256 of each API token in place of the token', async () => {
  const ctx = setupTest();

  const inputs = loadStickybeakInputs(
    buildStubConfig({ stickybeak: JSON.stringify(ctx.stickybeak) }),
    ctx.env,
  );

  invariant(inputs.stickybeak);

  const secrets = inputs.stickybeak.secrets;

  const values = await Promise.all(
    [
      secrets.tokenHashes.owner,
      secrets.tokenHashes.agents,
      secrets.githubApp.clientID,
      secrets.githubApp.privateKey,
      secrets.githubApp.webhookSecret,
      secrets.impdToken,
    ].map(async (value) => ({
      value: await resolveOutput(value),
      isSecret: await isSecret(value),
    })),
  );

  expect({ config: inputs.stickybeak.config, values }).toStrictEqual({
    config: ctx.stickybeak,
    values: [
      // printf %s owner-token-for-tests | sha256sum
      { value: '98bf3ce5701da62eae2a845fd1907c7b01783930d71d67389047ea7c530c68bb', isSecret: true },

      // printf %s agent-token-for-tests | sha256sum
      { value: 'ac57d3071e699476ac9058f625f4870bcd9ad92b7ffad018e55f34ab2546b20d', isSecret: true },
      { value: 'Iv23liOrchardApp', isSecret: true },
      { value: ctx.appKey, isSecret: true },
      { value: 'webhook-secret-for-tests', isSecret: true },
      { value: 'imp_previews-token-for-tests', isSecret: true },
    ],
  });
});

test.each([
  'STICKYBEAK_GITHUB_APP_CLIENT_ID',
  'STICKYBEAK_GITHUB_APP_PRIVATE_KEY',
  'STICKYBEAK_GITHUB_WEBHOOK_SECRET',
  'STICKYBEAK_IMPD_TOKEN',
  'STICKYBEAK_OWNER_TOKEN',
  'STICKYBEAK_AGENT_TOKEN',
])('it refuses stickybeak without %s', (variable) => {
  const ctx = setupTest();
  const stackConfig = buildStubConfig({ stickybeak: JSON.stringify(ctx.stickybeak) });

  expect(() => loadStickybeakInputs(stackConfig, { ...ctx.env, [variable]: '' })).toThrow(
    `${variable} is blank; stickybeak needs it while stack config "stickybeak" is set`,
  );
});

test('it refuses an owner and agents that share a token', () => {
  const ctx = setupTest();
  const stackConfig = buildStubConfig({ stickybeak: JSON.stringify(ctx.stickybeak) });
  const env = { ...ctx.env, STICKYBEAK_OWNER_TOKEN: 'agent-token-for-tests' };

  expect(() => loadStickybeakInputs(stackConfig, env)).toThrow(
    'STICKYBEAK_OWNER_TOKEN and STICKYBEAK_AGENT_TOKEN must each hold a token of its own',
  );
});

test("it refuses an App key that isn't an RSA key in PEM form", () => {
  const ctx = setupTest();
  const stackConfig = buildStubConfig({ stickybeak: JSON.stringify(ctx.stickybeak) });
  const env = { ...ctx.env, STICKYBEAK_GITHUB_APP_PRIVATE_KEY: 'not-a-key' };

  expect(() => loadStickybeakInputs(stackConfig, env)).toThrow(
    "STICKYBEAK_GITHUB_APP_PRIVATE_KEY must be the App's RSA private key, in PEM form",
  );
});

test.each([
  [
    'an image without a digest',
    { image: 'ghcr.io/zgeoff/stickybeak:0.1.0' },
    'stack config "stickybeak.image" must name an image by tag and digest',
  ],
  [
    'a machine image without a digest',
    { machineImage: 'ghcr.io/zgeoff/stickybeak-machine:0.1.0' },
    'stack config "stickybeak.machineImage" must name an image by tag and digest',
  ],
  [
    'a host name outside geoff.cloud',
    { hostname: 'stickybeak.example.com' },
    'stack config "stickybeak.hostname" must name a host under geoff.cloud',
  ],
  [
    'a host name that the exposure registry does not keep on the tailnet',
    { hostname: 'stickybeak-webhook.geoff.cloud' },
    'stack config "stickybeak.hostname" needs a tailnet-hostname entry for stickybeak-webhook.geoff.cloud',
  ],
  ['a repo that is not owner/name', { repos: [{ name: 'widgets' }] }, 'a repo as owner/name'],
  [
    "a secret that the server's config doesn't define",
    { repos: [{ name: 'acme/widgets', secrets: ['orchard-key'] }] },
    `stack config "stickybeak.repos.0.secrets.0" names a secret that the server's config doesn't define; it defines nixie-model`,
  ],
  [
    'a repo entry with a key it does not know',
    { repos: [{ name: 'acme/widgets', secret: ['nixie-model'] }] },
    'stack config "stickybeak.repos.0"',
  ],
  [
    'a repo listed twice, whatever its letter case',
    { repos: [{ name: 'acme/widgets' }, { name: 'acme/gears' }, { name: 'Acme/Widgets' }] },
    'stack config "stickybeak.repos" lists acme/widgets and Acme/Widgets, which GitHub reads as one repo; keep one entry',
  ],
  ['no repo', { repos: [] }, 'stack config "stickybeak.repos"'],
  ['a key it does not know', { backupImage: 'x' }, 'backupImage'],
])('it refuses %s', (_label, overrides, message) => {
  const ctx = setupTest();
  const stickybeak = JSON.stringify({ ...ctx.stickybeak, ...overrides });

  expect(() => loadStickybeakInputs(buildStubConfig({ stickybeak }), ctx.env)).toThrow(message);
});
