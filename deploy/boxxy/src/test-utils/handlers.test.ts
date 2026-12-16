import { expect, test } from 'bun:test';
import type { KeyObject } from 'node:crypto';
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { githubReads, installationTokens } from './constants.ts';
import { stubReadApp } from './stub-read-app.ts';

// signs a JWT with the key, and posts it to an installation's access_tokens endpoint
function setupTest() {
  return {
    signJWT: (key: KeyObject, claims: Readonly<Record<string, unknown>>): string => {
      const header = Buffer.from('{"alg":"RS256","typ":"JWT"}').toString('base64url');
      const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
      const signature = sign('sha256', Buffer.from(`${header}.${body}`), key);

      return `${header}.${body}.${signature.toString('base64url')}`;
    },
    postAccessTokens: (installationID: string, jwt: string): Promise<Response> =>
      fetch(`https://api.github.com/app/installations/${installationID}/access_tokens`, {
        method: 'POST',
        headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
        body: JSON.stringify({ permissions: { contents: 'read' } }),
      }),
  };
}

test('it mints a token that expires an hour after the JWT names as now, and records it', async () => {
  const ctx = setupTest();

  const jwt = ctx.signJWT(createPrivateKey(stubReadApp.privateKeyPEM), {
    iat: 1_800_000_000,
    exp: 1_800_000_540,
    iss: 'Iv23liStubReadApp',
  });

  const response = await ctx.postAccessTokens('91234567', jwt);

  expect({
    status: response.status,
    body: await response.json(),
    minted: installationTokens,
  }).toStrictEqual({
    status: 201,
    body: { token: 'ghs_stubRead1', expires_at: '2027-01-15T09:01:00.000Z' },
    minted: [
      {
        token: 'ghs_stubRead1',
        installationID: '91234567',
        permissions: { contents: 'read' },
        expiresAt: '2027-01-15T09:01:00.000Z',
      },
    ],
  });
});

test('it refuses a JWT signed with another key with 401', async () => {
  const ctx = setupTest();
  const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;

  const jwt = ctx.signJWT(otherKey, {
    iat: 1_800_000_000,
    exp: 1_800_000_540,
    iss: 'Iv23liStubReadApp',
  });

  const response = await ctx.postAccessTokens('91234567', jwt);

  expect(response.status).toBe(401);
});

test('it refuses a JWT that lasts past 10 minutes with 401', async () => {
  const ctx = setupTest();

  const jwt = ctx.signJWT(createPrivateKey(stubReadApp.privateKeyPEM), {
    iat: 1_800_000_000,
    exp: 1_800_000_601,
    iss: 'Iv23liStubReadApp',
  });

  const response = await ctx.postAccessTokens('91234567', jwt);

  expect(response.status).toBe(401);
});

test('it answers 404 for an installation the App does not have', async () => {
  const ctx = setupTest();

  const jwt = ctx.signJWT(createPrivateKey(stubReadApp.privateKeyPEM), {
    iat: 1_800_000_000,
    exp: 1_800_000_540,
    iss: 'Iv23liStubReadApp',
  });

  const response = await ctx.postAccessTokens('70000001', jwt);

  expect(response.status).toBe(404);
});

test("it answers a repo's default branch and records the read's authorization", async () => {
  const response = await fetch('https://api.github.com/repos/acme/widgets', {
    headers: { authorization: 'Bearer ghs_orchard' },
  });

  expect({ body: await response.json(), reads: githubReads }).toStrictEqual({
    body: { default_branch: 'main' },
    reads: [{ path: '/repos/acme/widgets', authorization: 'Bearer ghs_orchard' }],
  });
});

test("it answers a pull request's heads and records the read's authorization", async () => {
  const response = await fetch('https://api.github.com/repos/acme/widgets/pulls/7', {
    headers: { authorization: 'Bearer ghs_orchard' },
  });

  expect({ body: await response.json(), reads: githubReads }).toStrictEqual({
    body: { id: 7001, base: { sha: 'ba5e' }, head: { sha: 'c0ffee' }, changed_files: 1 },
    reads: [{ path: '/repos/acme/widgets/pulls/7', authorization: 'Bearer ghs_orchard' }],
  });
});
