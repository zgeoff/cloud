import { expect, test } from 'bun:test';
import { createPrivateKey } from 'node:crypto';
import { systemClock } from '@zgeoff/std';
import { createFakeGitHub } from '@zgeoff/testing/github';
import { buildAppJWT } from '../build-app-jwt.ts';
import { failNextMint } from './fail-next-mint.ts';
import { network } from './network.ts';
import { seedReadApp } from './seed-read-app.ts';
import { stubReadApp } from './stub-read-app.ts';

function setupTest() {
  const github = createFakeGitHub();

  network.use(...github.handlers);

  const jwt = buildAppJWT(
    stubReadApp.clientID,
    createPrivateKey(stubReadApp.privateKeyPEM),
    systemClock.now(),
  );

  return {
    github,
    jwt,
    mint: async (token: string) => {
      const response = await fetch(
        'https://api.github.com/app/installations/91234567/access_tokens',
        { method: 'POST', headers: { authorization: `Bearer ${token}` } },
      );

      return response.status;
    },
  };
}

test('it fails one accepted mint with 500, and leaves a refused mint and later ones alone', async () => {
  const ctx = setupTest();

  seedReadApp(ctx.github);
  failNextMint(ctx.github);

  const statuses = [await ctx.mint('not-a-jwt'), await ctx.mint(ctx.jwt), await ctx.mint(ctx.jwt)];

  expect(statuses).toStrictEqual([401, 500, 201]);
});
