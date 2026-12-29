import { expect, test } from 'bun:test';
import { isSecret, secret } from '@pulumi/pulumi';
import invariant from 'tiny-invariant';
import { buildMockNixieInputs } from '../src/test-utils/build-mock-nixie-inputs.ts';
import { buildStubConfig } from '../src/test-utils/build-stub-config.ts';
import { resolveOutput } from '../src/test-utils/resolve-output.ts';
import { loadNixieInputs } from './load-nixie-inputs.ts';

function setupTest() {
  const inputs = buildMockNixieInputs();

  return {
    backupImage: {
      reference: inputs.storeBackup.image,
      pullCredential: { username: 'fixture', token: secret('pull') },
    },
    config: {
      ...inputs.config,
      hostname: 'nixie.geoff.cloud',
      backupImage: inputs.backup.image,
    },
    env: {
      NIXIE_IMPORTED_CLAIM_UID: inputs.importedClaimUID,
      NIXIE_V2_ROOT_KEY: Buffer.alloc(32).toString('base64'),
      NIXIE_V2_OWNER_NAME: 'Fixture',
      NIXIE_V2_CAPSOLVER_KEY: 'fixture',
      NIXIE_IMPD_TOKEN: 'fixture',
      NIXIE_V2_RESTIC_PASSWORD: 'data',
      NIXIE_V2_KEY_RESTIC_PASSWORD: 'keys',
      NIXIE_R2_ACCESS_KEY_ID: 'id',
      NIXIE_R2_SECRET_ACCESS_KEY: 'access',
      NIXIE_R2_ENDPOINT: 'https://storage.example.test',
      NIXIE_R2_BUCKET: 'backups',
      CLOUDFLARE_API_TOKEN: 'dns',
    },
  };
}

test('it needs no credentials without a deployment', () => {
  expect(loadNixieInputs(buildStubConfig({}), {}, undefined)).toStrictEqual({});
});

test('it keeps the imported root key and each backup repository secret and separate', async () => {
  const ctx = setupTest();
  const config = ctx.config;
  const env = ctx.env;
  const stack = buildStubConfig({ nixie: JSON.stringify(config) });
  const nixie = loadNixieInputs(stack, env, ctx.backupImage).nixie;

  invariant(nixie !== undefined);

  expect(nixie.importedClaimUID).toBe(env.NIXIE_IMPORTED_CLAIM_UID);
  expect(nixie.backup.pullCredential).toBe(ctx.backupImage.pullCredential);

  const rootKeyResult = await resolveOutput(nixie.secrets.rootKey);

  expect(rootKeyResult).toBe(env.NIXIE_V2_ROOT_KEY);

  for (const value of [
    ...Object.values(nixie.secrets),
    ...Object.values(nixie.backup.secrets),
    ...Object.values(nixie.storeBackup.secrets),
  ]) {
    const valueResult = await isSecret(value);

    expect(valueResult).toBeTrue();
  }

  const backup = nixie.backup.secrets;

  const dataRepositoryResult = await resolveOutput(backup.dataRepository);

  expect(dataRepositoryResult).toBe('s3:https://storage.example.test/backups/nixie-v2');

  const keyRepositoryResult = await resolveOutput(backup.keyRepository);

  expect(keyRepositoryResult).toBe('s3:https://storage.example.test/backups/nixie-v2-keys');

  const dataPasswordResult = await resolveOutput(backup.dataPassword);

  expect(dataPasswordResult).toBe('data');

  const keyPasswordResult = await resolveOutput(backup.keyPassword);

  expect(keyPasswordResult).toBe('keys');

  const store = nixie.storeBackup;

  expect(store.image).toBe(ctx.backupImage.reference);

  const storeRepositoryResult = await resolveOutput(store.secrets.repository);

  expect(storeRepositoryResult).toBe('s3:https://storage.example.test/backups/nixie-store');

  const storePasswordResult = await resolveOutput(store.secrets.password);

  expect(storePasswordResult).toBe('data');
});

test.each([
  ['phase', undefined],
  ['phase', 'offline'],
  ['phase', 'stopped'],
  ['hostname', 'example.test'],
  ['image', 'latest'],
  ['backupImage', 'latest'],
  ['modelGuestImage', 'bun'],
  ['ownerZone', ''],
  ['codeImage', `ghcr.io/zgeoff/nixie-code:0.2.0@sha256:${'4'.repeat(64)}`],
  ['codeImage', undefined],
  ['computerImage', undefined],
  ['drawImage', undefined],
] as const)('it rejects an invalid %s of %s', (key, value) => {
  const ctx = setupTest();
  const config = ctx.config;
  const env = ctx.env;
  const stack = buildStubConfig({ nixie: JSON.stringify({ ...config, [key]: value }) });

  expect(() => loadNixieInputs(stack, env, ctx.backupImage)).toThrow(key);
});

test.each([
  'NIXIE_IMPORTED_CLAIM_UID',
  'NIXIE_V2_ROOT_KEY',
  'NIXIE_IMPD_TOKEN',
  'NIXIE_V2_CAPSOLVER_KEY',
  'NIXIE_V2_OWNER_NAME',
  'NIXIE_V2_RESTIC_PASSWORD',
  'NIXIE_V2_KEY_RESTIC_PASSWORD',
  'NIXIE_R2_BUCKET',
  'NIXIE_R2_ACCESS_KEY_ID',
  'NIXIE_R2_SECRET_ACCESS_KEY',
  'CLOUDFLARE_API_TOKEN',
])('it refuses a blank %s even with v1 passwords available', (key) => {
  const ctx = setupTest();
  const config = ctx.config;
  const env = ctx.env;
  const stack = buildStubConfig({ nixie: JSON.stringify(config) });

  const incomplete = {
    ...env,
    NIXIE_RESTIC_PASSWORD: 'old',
    NIXIE_KEY_RESTIC_PASSWORD: 'old-keys',
    [key]: ' ',
  };

  expect(() => loadNixieInputs(stack, incomplete, ctx.backupImage)).toThrow(key);
});

test('it refuses a mismatched backup release and a missing backup image', () => {
  const ctx = setupTest();
  const config = ctx.config;
  const env = ctx.env;
  const other = { ...config, backupImage: config.backupImage.replace(':0.1.0', ':0.2.0') };

  expect(() =>
    loadNixieInputs(buildStubConfig({ nixie: JSON.stringify(other) }), env, ctx.backupImage),
  ).toThrow('backupImage');

  expect(() =>
    loadNixieInputs(buildStubConfig({ nixie: JSON.stringify(config) }), env, undefined),
  ).toThrow('GHCR');
});

test.each([31, 33])('it rejects a %i-byte root key', (length) => {
  const ctx = setupTest();
  const stack = buildStubConfig({ nixie: JSON.stringify(ctx.config) });
  const env = { ...ctx.env, NIXIE_V2_ROOT_KEY: Buffer.alloc(length).toString('base64') };

  expect(() => loadNixieInputs(stack, env, ctx.backupImage)).toThrow('32 bytes');
});

test('it rejects a malformed import UID without disclosing it', () => {
  const ctx = setupTest();
  const stack = buildStubConfig({ nixie: JSON.stringify(ctx.config) });
  const env = { ...ctx.env, NIXIE_IMPORTED_CLAIM_UID: 'invalid' };

  expect(() => loadNixieInputs(stack, env, ctx.backupImage)).toThrow(
    /^NIXIE_IMPORTED_CLAIM_UID must be the UID of the imported claim$/u,
  );
});
