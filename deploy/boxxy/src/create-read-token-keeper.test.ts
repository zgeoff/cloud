import { expect, onTestFinished, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { waitFor } from '@zgeoff/testing';
import { createFakeClock } from '@zgeoff/testing/clock';
import { HttpResponse, http } from 'msw';
import invariant from 'tiny-invariant';
import type { ReadTokenKeeper } from './create-read-token-keeper.ts';
import { createReadTokenKeeper } from './create-read-token-keeper.ts';
import { installationTokens } from './test-utils/constants.ts';
import { network } from './test-utils/network.ts';
import { stubReadApp } from './test-utils/stub-read-app.ts';

function setupTest() {
  const clock = createFakeClock({ startMs: Date.parse('2026-12-16T10:00:00.000Z') });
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

    // starts the keeper on the stand-in App, and stops it when the test ends
    startKeeper: async (): Promise<ReadTokenKeeper> => {
      const created = await createReadTokenKeeper(app, dependencies);

      invariant(created.kind === 'started', 'the keeper refused to start');
      onTestFinished(created.keeper.stop);

      return created.keeper;
    },

    // resolves once the stand-in has minted this many tokens
    waitForMints: (count: number) =>
      waitFor(() => {
        invariant(installationTokens.length === count, `waiting for mint ${count}`);
      }),
  };
}

test('it mints the read App a token of its installation that reads contents and pull requests only', async () => {
  const ctx = setupTest();

  const keeper = await ctx.startKeeper();

  expect({ token: keeper.token, minted: installationTokens }).toStrictEqual({
    token: 'ghs_stubRead1',
    minted: [
      {
        token: 'ghs_stubRead1',
        installationID: '91234567',
        permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
        expiresAt: '2026-12-16T11:00:00.000Z',
      },
    ],
  });
});

test('it refuses, naming the App, its installation and the status, when GitHub mints no token', async () => {
  const ctx = setupTest();

  network.use(
    http.post('https://api.github.com/app/installations/:id/access_tokens', () =>
      HttpResponse.json({ message: 'Bad credentials', status: '401' }, { status: 401 }),
    ),
  );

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

  const keeper = await ctx.startKeeper();

  ctx.clock.advance(45 * 60_000 - 1);

  expect({ token: keeper.token, mints: installationTokens.length }).toStrictEqual({
    token: 'ghs_stubRead1',
    mints: 1,
  });
});

test('it holds a fresh token once 15 minutes of the first remain', async () => {
  const ctx = setupTest();

  const keeper = await ctx.startKeeper();

  ctx.clock.advance(45 * 60_000);

  await ctx.waitForMints(2);

  expect(keeper.token).toBe('ghs_stubRead2');
});

test('it saves its first token and each refreshed token for git', async () => {
  const ctx = setupTest();

  await ctx.startKeeper();

  ctx.clock.advance(45 * 60_000);

  await ctx.waitForMints(2);

  await waitFor(() => {
    invariant(ctx.savedTokens.length === 2, 'waiting for the second save');
  });

  expect(ctx.savedTokens).toStrictEqual(['ghs_stubRead1', 'ghs_stubRead2']);
});

test('it mints and saves again a minute after a refreshed token fails to save', async () => {
  const ctx = setupTest();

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
    saved: ['ghs_stubRead1', 'ghs_stubRead3'],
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

  const keeper = await ctx.startKeeper();

  network.use(
    http.post(
      'https://api.github.com/app/installations/:id/access_tokens',
      () => HttpResponse.json({ message: 'Server Error' }, { status: 500 }),
      { once: true },
    ),
  );

  ctx.clock.advance(45 * 60_000);

  await waitFor(() => {
    invariant(ctx.logs.length === 1, 'waiting for the failure to log');
  });

  expect({ token: keeper.token, logs: ctx.logs }).toStrictEqual({
    token: 'ghs_stubRead1',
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

  const keeper = await ctx.startKeeper();

  network.use(
    http.post(
      'https://api.github.com/app/installations/:id/access_tokens',
      () => HttpResponse.json({ message: 'Server Error' }, { status: 500 }),
      { once: true },
    ),
  );

  ctx.clock.advance(45 * 60_000);

  await waitFor(() => {
    invariant(ctx.clock.countPending() === 1 && ctx.logs.length === 1, 'waiting for the retry');
  });

  ctx.clock.advance(60_000);

  await ctx.waitForMints(2);

  expect(keeper.token).toBe('ghs_stubRead2');
});

test('it mints no token once stopped', async () => {
  const ctx = setupTest();

  const keeper = await ctx.startKeeper();

  await keeper.stop();

  ctx.clock.advance(2 * 3_600_000);

  expect({ pending: ctx.clock.countPending(), mints: installationTokens.length }).toStrictEqual({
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

  const keeper = await ctx.startKeeper();

  network.use(
    http.post('https://api.github.com/app/installations/:id/access_tokens', async () => {
      asked.resolve(undefined);

      await answered.promise;

      return HttpResponse.json(
        { token: 'ghs_stubRead2', expires_at: '2026-12-16T11:45:00.000Z' },
        { status: 201 },
      );
    }),
  );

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
  expect(ctx.savedTokens).toStrictEqual(['ghs_stubRead1']);
});
