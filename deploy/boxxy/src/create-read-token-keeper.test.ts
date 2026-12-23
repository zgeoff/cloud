import { expect, onTestFinished, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { setImmediate as waitForImmediate } from 'node:timers/promises';
import { waitFor } from '@zgeoff/testing';
import { createFakeClock } from '@zgeoff/testing/clock';
import { createFakeGitHub } from '@zgeoff/testing/github';
import invariant from 'tiny-invariant';
import type { ReadTokenKeeper } from './create-read-token-keeper.ts';
import { createReadTokenKeeper } from './create-read-token-keeper.ts';
import { failNextMint } from './test-utils/fail-next-mint.ts';
import { network } from './test-utils/network.ts';
import { seedReadApp } from './test-utils/seed-read-app.ts';
import { stubReadApp } from './test-utils/stub-read-app.ts';

function setupTest() {
  const clock = createFakeClock({ startMs: Date.parse('2026-12-16T10:00:00.000Z') });
  const github = createFakeGitHub({ clock });

  network.use(...github.handlers);

  const logs: Readonly<Record<string, string>>[] = [];
  const savedTokens: string[] = [];

  const keepToken = (token: string) => {
    savedTokens.push(token);
  };

  let save = keepToken;

  const dependencies = {
    fetch,
    clock,
    writeLog: (entry: Readonly<Record<string, string>>) => {
      logs.push(entry);
    },
    writeToken: async (token: string) => {
      save(token);
    },
  };

  const app = {
    clientID: stubReadApp.clientID,
    installationID: stubReadApp.installationID,
    privateKey: stubReadApp.privateKeyPEM,
  };

  return {
    clock,
    github,
    logs,
    savedTokens,
    // the next save throws, and each save after it keeps its token
    failNextSave: () => {
      save = () => {
        save = keepToken;
        throw new Error('disk full');
      };
    },
    app,
    createKeeper: (readApp: typeof app) => createReadTokenKeeper(readApp, dependencies),

    // starts the keeper on the read App, and stops it when the test ends
    startKeeper: async (): Promise<ReadTokenKeeper> => {
      const created = await createReadTokenKeeper(app, dependencies);

      invariant(created.kind === 'started', 'the keeper refused to start');
      onTestFinished(created.keeper.stop);

      return created.keeper;
    },

    // The mints the keeper has asked GitHub for, refused ones too. A mint for another installation,
    // which GitHub refuses, takes the same route, so it arrives after any the keeper has in flight.
    countAskedMints: async () => {
      await fetch('https://api.github.com/app/installations/1/access_tokens', {
        method: 'POST',
        body: '{}',
      });

      return github.requests.filter(
        (sent) => sent.path === `/app/installations/${app.installationID}/access_tokens`,
      ).length;
    },

    // resolves once the stand-in has minted this many tokens
    waitForMints: (count: number) =>
      waitFor(() => {
        invariant(github.tokens.list().length === count, `waiting for mint ${count}`);
      }),
  };
}

test('it mints the read App a token of its installation that reads contents and pull requests only', async () => {
  const ctx = setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first'] });

  const keeper = await ctx.startKeeper();

  expect({ token: keeper.token, minted: ctx.github.tokens.list() }).toStrictEqual({
    token: 'ghs_first',
    minted: [
      {
        token: 'ghs_first',
        installationID: 91_234_567,
        permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
        expiresAt: '2026-12-16T11:00:00Z',
      },
    ],
  });
});

test("it signs its App's JWT as issued a minute before the clock, for ten minutes", async () => {
  const ctx = setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first'] });

  await ctx.startKeeper();

  const claims = ctx.github.requests[0]?.headers['authorization']?.split('.')[1] ?? '';

  expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toStrictEqual({
    iat: Date.parse('2026-12-16T09:59:00.000Z') / 1000,
    exp: Date.parse('2026-12-16T10:09:00.000Z') / 1000,
    iss: 'Iv23liStubReadApp',
  });
});

test('it refuses, naming the App, its installation and the status, when GitHub knows no such App', async () => {
  const ctx = setupTest();

  expect(await ctx.createKeeper(ctx.app)).toStrictEqual({
    kind: 'refused',
    message:
      "the boxxy server can't start without its read token: the GitHub App Iv23liStubReadApp could not mint a token on installation 91234567: GitHub answered 401 to POST /app/installations/91234567/access_tokens",
  });
});

test('it refuses, without quoting it, a private key it cannot read', async () => {
  const ctx = setupTest();

  expect(
    await ctx.createKeeper({ ...ctx.app, privateKey: 'orchard-key-that-is-no-pem' }),
  ).toStrictEqual({
    kind: 'refused',
    message:
      "the boxxy server can't sign with the private key of the GitHub App Iv23liStubReadApp on installation 91234567; set BOXXY_READ_APP_PRIVATE_KEY to the App's RSA key in PEM",
  });
});

test('it refuses, naming the App and its installation, a key that is not RSA', async () => {
  const ctx = setupTest();

  const ed25519PEM = generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();

  expect(await ctx.createKeeper({ ...ctx.app, privateKey: ed25519PEM })).toStrictEqual({
    kind: 'refused',
    message:
      "the boxxy server can't sign with the private key of the GitHub App Iv23liStubReadApp on installation 91234567; set BOXXY_READ_APP_PRIVATE_KEY to the App's RSA key in PEM",
  });
});

test('it keeps its first token until 15 minutes before it expires', async () => {
  const ctx = setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first'] });

  const keeper = await ctx.startKeeper();

  ctx.clock.advance(45 * 60_000 - 1);

  const mints = await ctx.countAskedMints();

  // a refresh that has fired leaves no schedule until it ends
  expect({ token: keeper.token, mints, pending: ctx.clock.countPending() }).toStrictEqual({
    token: 'ghs_first',
    mints: 1,
    pending: 1,
  });
});

test('it holds a fresh token once 15 minutes of the first remain', async () => {
  const ctx = setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first', 'ghs_second'] });

  const keeper = await ctx.startKeeper();

  ctx.clock.advance(45 * 60_000);

  await waitFor(() => {
    expect(keeper.token).toBe('ghs_second');
  });
});

test('it saves its first token and each refreshed token for git', async () => {
  const ctx = setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first', 'ghs_second'] });

  await ctx.startKeeper();

  ctx.clock.advance(45 * 60_000);

  await ctx.waitForMints(2);

  await waitFor(() => {
    invariant(ctx.savedTokens.length === 2, 'waiting for the second save');
  });

  expect(ctx.savedTokens).toStrictEqual(['ghs_first', 'ghs_second']);
});

test('it mints and saves again a minute after a refreshed token fails to save', async () => {
  const ctx = setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first', 'ghs_second', 'ghs_third'] });

  await ctx.startKeeper();

  ctx.failNextSave();
  ctx.clock.advance(45 * 60_000);

  await ctx.waitForMints(2);

  await waitFor(() => {
    invariant(ctx.logs.length === 1, 'waiting for the failed save to log');
  });

  ctx.clock.advance(60_000);

  await ctx.waitForMints(3);

  await waitFor(() => {
    invariant(ctx.savedTokens.length === 2, 'waiting for the second save');
  });

  expect({ saved: ctx.savedTokens, logs: ctx.logs }).toStrictEqual({
    saved: ['ghs_first', 'ghs_third'],
    logs: [
      {
        level: 'error',
        message: "boxxy server couldn't save its refreshed read token for git",
        reason: 'Error: disk full',
      },
    ],
  });
});

test('it keeps its token and logs the failure when a refresh fails', async () => {
  const ctx = setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first'] });

  const keeper = await ctx.startKeeper();

  failNextMint(ctx.github);

  ctx.clock.advance(45 * 60_000);

  await waitFor(() => {
    invariant(ctx.logs.length === 1, 'waiting for the failure to log');
  });

  expect({ token: keeper.token, logs: ctx.logs }).toStrictEqual({
    token: 'ghs_first',
    logs: [
      {
        level: 'error',
        message: 'boxxy server kept its read token after a failed refresh',
        reason:
          'the GitHub App Iv23liStubReadApp could not mint a token on installation 91234567: GitHub answered 500 to POST /app/installations/91234567/access_tokens',
        expiresAt: '2026-12-16T11:00:00.000Z',
      },
    ],
  });
});

test('it tries a failed refresh again a minute later', async () => {
  const ctx = setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first', 'ghs_second', 'ghs_third'] });

  const keeper = await ctx.startKeeper();

  // GitHub mints the second token, and its answer is lost
  failNextMint(ctx.github);

  ctx.clock.advance(45 * 60_000);

  await waitFor(() => {
    invariant(ctx.clock.countPending() === 1 && ctx.logs.length === 1, 'waiting for the retry');
  });

  ctx.clock.advance(60_000);

  await waitFor(() => {
    expect(keeper.token).toBe('ghs_third');
  });
});

test('it mints no token once stopped', async () => {
  const ctx = setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first'] });

  const keeper = await ctx.startKeeper();

  await keeper.stop();

  // work that the stop left queued gets its turn before the clock moves
  await waitForImmediate();

  const pendingOnceStopped = ctx.clock.countPending();

  ctx.clock.advance(2 * 3_600_000);

  const mints = await ctx.countAskedMints();

  expect({ pendingOnceStopped, pending: ctx.clock.countPending(), mints }).toStrictEqual({
    pendingOnceStopped: 0,
    pending: 0,
    mints: 1,
  });
});

test('it waits for a refresh in flight when it stops, and saves no token from it', async () => {
  const ctx = setupTest();
  const asked = Promise.withResolvers<undefined>();
  const answered = Promise.withResolvers<undefined>();

  // before the keeper's own stop, which waits for the refresh
  onTestFinished(() => {
    answered.resolve(undefined);
  });

  seedReadApp(ctx.github, { tokens: ['ghs_first', 'ghs_second'] });

  const keeper = await ctx.startKeeper();

  ctx.github.intercept(async (_request, answer) => {
    asked.resolve(undefined);

    await answered.promise;

    return answer();
  });

  ctx.clock.advance(45 * 60_000);

  await asked.promise;

  const stopping = keeper.stop();

  // a stop that waits for nothing settles within one turn of the event loop
  const turned = Promise.withResolvers<undefined>();

  setImmediate(turned.resolve);

  await turned.promise;

  const whileRefreshing = Bun.peek.status(stopping);

  answered.resolve(undefined);

  await stopping;

  expect(whileRefreshing).toBe('pending');
  expect(ctx.savedTokens).toStrictEqual(['ghs_first']);
});
