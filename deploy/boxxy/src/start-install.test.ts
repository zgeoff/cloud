import { expect, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PublicDoor } from '@boxxy/auth-oauth';
import { authorizeTestClient } from '@boxxy/auth-oauth/test-utils/authorize-test-client';
import { openSQLiteStore } from '@boxxy/server/adapters';
import { startSpawn } from '@boxxy/spawn-subprocess';
import { createTestIdentityIssuer } from '@impz/testing/identity';
import { systemClock, toSettledResult } from '@zgeoff/std';
import { waitFor } from '@zgeoff/testing';
import { createFakeGitHub } from '@zgeoff/testing/github';
import invariant from 'tiny-invariant';
import { buildInstallPaths } from './build-install-paths.ts';
import type { LivePutReplay } from './run-live-put-replay.ts';
import { startInstall } from './start-install.ts';
import { buildImpdListHandler } from './test-utils/build-impd-list-handler.ts';
import { buildMockAtcDeploymentFiles } from './test-utils/build-mock-atc-deployment-files.ts';
import { buildMockDeploymentFiles } from './test-utils/build-mock-deployment-files.ts';
import { buildMockInstallEnv } from './test-utils/build-mock-install-env.ts';
import { buildMockPepysFeedDeploymentFiles } from './test-utils/build-mock-pepys-feed-deployment-files.ts';
import { callBoxxyRPC } from './test-utils/call-boxxy-rpc.ts';
import { failNextMint } from './test-utils/fail-next-mint.ts';
import { network } from './test-utils/network.ts';
import { seedReadApp } from './test-utils/seed-read-app.ts';
import { stubReadApp } from './test-utils/stub-read-app.ts';

async function setupTest() {
  const dataFolder = await mkdtemp(path.join(tmpdir(), 'boxxy-install-'));

  const installFolder = path.join(import.meta.dir, '..');

  // the time the imp door reads, which a test sets; a refresh of the read token fires only when a
  // test asks, and each stays until it is cancelled
  let nowMs = 0;

  const refreshes = new Set<() => void>();

  // the real sleep, under a now and a schedule the test moves
  // the `noslop-imp` worker's next sweep, ten minutes on, is no refresh, and never fires here
  const clock = {
    ...systemClock,
    now: () => nowMs,
    schedule: (fire: () => void, delayMs: number) => {
      if (delayMs === 10 * 60_000) {
        return () => {};
      }

      refreshes.add(fire);

      return () => {
        refreshes.delete(fire);
      };
    },
  };

  // GitHub checks the App's JWT, and times each token, by the clock the install signs with
  const github = createFakeGitHub({ clock });

  network.use(...github.handlers, buildImpdListHandler());

  const writeLog = () => {};

  onTestFinished(() => rm(dataFolder, { recursive: true, force: true }));

  // Starts the install, stops it when the test ends, and answers the loopback URL it serves on,
  // a stop that a test may call before the end, and the replay of the kept put.
  const start = async (
    env: Record<string, string | undefined>,
  ): Promise<{
    url: string;
    stop: () => Promise<void>;
    replay: LivePutReplay;
    doorURL: string | undefined;
    door: PublicDoor | undefined;
  }> => {
    const started = await startInstall(env, {
      fetch,
      installFolder,
      clock,
      spawn: startSpawn,
      writeLog,
    });

    invariant(started.kind === 'started', 'the install refused to start');

    let stopping: Promise<void> | undefined;
    const stop = (): Promise<void> => (stopping ??= started.server.stop());

    onTestFinished(stop);

    return {
      url: started.server.url.replace('0.0.0.0', '127.0.0.1'),
      stop,
      replay: started.replay,
      doorURL: started.doorURL,
      door: started.door,
    };
  };

  return {
    dataFolder,
    github,
    start,
    startInstall: (env: Record<string, string | undefined>) =>
      startInstall(env, { fetch, installFolder, clock, spawn: startSpawn, writeLog }),
    setNow: (value: number) => {
      nowMs = value;
    },
    readDataFolder: () => readdir(dataFolder),
    countPendingRefreshes: () => refreshes.size,

    // starts each refresh of the read token that is due, as the clock does
    fireRefreshes: () => {
      for (const fire of refreshes) {
        fire();
      }
    },

    // who filed each item of this key, from the facts in the server's store
    readFiledBy: async (key: string) => {
      const store = await openSQLiteStore(buildInstallPaths(dataFolder).store);

      const facts = await store.withTransaction((transaction) =>
        transaction.readFacts({ after: 0, through: null, limit: 100 }),
      );

      return facts.flatMap((fact) =>
        fact.type === 'item.filed' && fact.item === key ? [fact.filedBy] : [],
      );
    },

    writeKeptPut: (text: string) => Bun.write(path.join(dataFolder, 'live-put.json'), text),

    // a store with no saved live version, as a server before saved versions left it
    removeStore: async () => {
      const store = buildInstallPaths(dataFolder).store;

      await Promise.all(
        [store, `${store}-wal`, `${store}-shm`].map((file) => rm(file, { force: true })),
      );
    },
  };
}

test('it puts a version with every part hosted when the deploy caller calls versions.put', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  const url = started.url;

  const answer = await callBoxxyRPC(url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockDeploymentFiles(['Read', 'Glob', 'Grep', 'Bash', 'Edit', 'Write']),
  });

  expect(answer).toStrictEqual({
    status: 200,
    body: { json: { hash: expect.any(String), manifest: expect.any(Object) } },
  });
});

test('it puts a version whose recipe runs on the atc-session worker and reports to atc-message', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  const answer = await callBoxxyRPC(started.url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockAtcDeploymentFiles(),
  });

  expect(answer).toStrictEqual({
    status: 200,
    body: { json: { hash: expect.any(String), manifest: expect.any(Object) } },
  });
});

test("it puts a version whose source runs on the pepys feed plug-in's workflow-failing event", async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  const answer = await callBoxxyRPC(started.url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockPepysFeedDeploymentFiles(),
  });

  expect(answer).toStrictEqual({
    status: 200,
    body: { json: { hash: expect.any(String), manifest: expect.any(Object) } },
  });
});

test('it refuses a draft when it starts with no sandbox for the evaluator', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  const answer = await callBoxxyRPC(started.url, 'owner-token-1111', 'draft/put', {
    baseCommit: 'c0ffee',
    files: buildMockDeploymentFiles(['Read']),
  });

  expect(answer).toStrictEqual({
    status: expect.any(Number),
    body: {
      json: {
        defined: true,
        code: 'draft_refused',
        message: expect.any(String),
        data: { next: 'boxxy check', family: 'refused' },
      },
    },
  });
});

test('it refuses every call of the deploy caller but versions.put', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  const url = started.url;

  const answer = await callBoxxyRPC(url, 'deploy-token-3333', 'item/list', {});

  expect(answer).toStrictEqual({
    status: 400,
    body: {
      json: {
        defined: true,
        code: 'call_refused',
        message: 'the deploy caller may call only versions.put',
        data: { next: 'boxxy --help', family: 'refused' },
      },
    },
  });
});

test.each([['owner-token-1111'], ['lead-agent-token-2222']])(
  'it answers an item list for the caller with %s',
  async (token) => {
    const ctx = await setupTest();

    seedReadApp(ctx.github);

    const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

    const url = started.url;

    const answer = await callBoxxyRPC(url, token, 'item/list', {});

    expect(answer).toStrictEqual({ status: 200, body: { json: { items: [] } } });
  },
);

test('it refuses a call whose token names no caller', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  const url = started.url;

  const answer = await callBoxxyRPC(url, 'not-a-token', 'item/list', {});

  expect(answer).toMatchObject({ status: 400, body: { json: { code: 'call_refused' } } });
});

test('it refuses a put whose skills pin is not a full commit hash', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  const url = started.url;

  const answer = await callBoxxyRPC(url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockDeploymentFiles(['Read'], 'main'),
  });

  expect(answer).toMatchObject({
    status: 400,
    body: {
      json: {
        code: 'version_refused',
        message: expect.stringContaining('a skills pin is a full commit hash'),
      },
    },
  });
});

test('it refuses to start without a secret, and leaves the data folder empty', async () => {
  const ctx = await setupTest();

  const started = await ctx.startInstall(
    buildMockInstallEnv(ctx.dataFolder, { CLAUDE_CODE_OAUTH_TOKEN: undefined }),
  );

  expect(started).toStrictEqual({
    kind: 'refused',
    message:
      "the boxxy server can't start without these variables, which are missing or empty: CLAUDE_CODE_OAUTH_TOKEN",
  });

  const written = await ctx.readDataFolder();

  expect(written).toStrictEqual([]);
});

test('it refuses to start when the read App has no such installation, and leaves the data folder empty', async () => {
  const ctx = await setupTest();

  ctx.github.apps.seed({
    clientID: stubReadApp.clientID,
    privateKey: stubReadApp.privateKeyPEM,
  });

  const started = await ctx.startInstall(buildMockInstallEnv(ctx.dataFolder));

  expect(started).toStrictEqual({
    kind: 'refused',
    message:
      "the boxxy server can't start without its read token: the GitHub App Iv23liStubReadApp could not mint a token on installation 91234567: GitHub answered 404 to POST /app/installations/91234567/access_tokens",
  });

  const written = await ctx.readDataFolder();

  expect(written).toStrictEqual([]);
});

test('it rejects, and schedules no refresh, when it cannot save its first read token', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  await expect(ctx.startInstall(buildMockInstallEnv('/dev/null'))).rejects.toMatchObject({
    code: 'ENOTDIR',
    path: '/dev/null/git',
  });

  expect({
    mints: ctx.github.tokens.list().length,
    pending: ctx.countPendingRefreshes(),
  }).toStrictEqual({ mints: 1, pending: 0 });
});

test('it cancels the refresh of the read token when the start fails after the mint', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  // a folder where the store's file belongs, so the store can't open
  await mkdir(buildInstallPaths(ctx.dataFolder).store);

  await expect(ctx.startInstall(buildMockInstallEnv(ctx.dataFolder))).rejects.toThrow();

  expect({
    mints: ctx.github.tokens.list().length,
    pending: ctx.countPendingRefreshes(),
  }).toStrictEqual({ mints: 1, pending: 0 });
});

test('it stops serving while a refresh of the read token waits on GitHub, and waits for the refresh', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const asked = Promise.withResolvers<undefined>();
  const answered = Promise.withResolvers<undefined>();

  // before the install's own stop, which waits for the refresh
  onTestFinished(() => {
    answered.resolve(undefined);
  });

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  ctx.github.intercept(async (_request, answer) => {
    asked.resolve(undefined);

    await answered.promise;

    return answer();
  });

  ctx.fireRefreshes();

  await asked.promise;

  const stopping = started.stop();

  await waitFor(
    async () => {
      const probed = await toSettledResult(fetch(started.url));

      invariant(probed.status === 'rejected', 'the server still answers');
    },
    { timeoutMs: 2000 },
  );

  const whileRefreshing = Bun.peek.status(stopping);

  answered.resolve(undefined);

  await stopping;

  expect(whileRefreshing).toBe('pending');
});

test('it stops while a refresh of the read token waits on GitHub, and schedules no retry once GitHub fails it', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const asked = Promise.withResolvers<undefined>();
  const answered = Promise.withResolvers<undefined>();

  // before the install's own stop, which waits for the refresh
  onTestFinished(() => {
    answered.resolve(undefined);
  });

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  failNextMint(ctx.github);

  // answers through the failure above once the test lets it
  ctx.github.intercept(async (_request, answer) => {
    asked.resolve(undefined);

    await answered.promise;

    return answer();
  });

  ctx.fireRefreshes();

  await asked.promise;

  const stopping = started.stop();

  await waitFor(
    async () => {
      const probed = await toSettledResult(fetch(started.url));

      invariant(probed.status === 'rejected', 'the server still answers');
    },
    { timeoutMs: 2000 },
  );

  const whileRefreshing = Bun.peek.status(stopping);

  answered.resolve(undefined);

  await stopping;

  expect({ whileRefreshing, pending: ctx.countPendingRefreshes() }).toStrictEqual({
    whileRefreshing: 'pending',
    pending: 0,
  });
});

test('it files an item after a restart on the saved version, and puts no kept input', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const env = buildMockInstallEnv(ctx.dataFolder);

  const first = await ctx.start(env);

  await callBoxxyRPC(first.url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockDeploymentFiles(['Read', 'Bash']),
  });

  await first.stop();

  const second = await ctx.start(env);

  const answer = await callBoxxyRPC(second.url, 'owner-token-1111', 'item/file', {
    type: 'chore',
    key: 'tidy-the-readme',
    title: 'Tidy the README',
    fields: { repo: 'acme/widgets' },
  });

  expect({ replay: second.replay, status: answer.status }).toStrictEqual({
    replay: { kind: 'restored' },
    status: 200,
  });
});

test("it saves the read App's token where git's credential helper reads it, for the server alone", async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first'] });

  await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  const file = Bun.file(buildInstallPaths(ctx.dataFolder).gitToken);

  expect({ token: await file.text(), mode: (await file.stat()).mode & 0o777 }).toStrictEqual({
    token: 'ghs_first',
    mode: 0o600,
  });
});

test('it starts with no live version when it has never kept a put', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  expect(started.replay).toStrictEqual({ kind: 'none' });
});

test('it puts the last passing put again when the store has no saved live version', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const env = buildMockInstallEnv(ctx.dataFolder);

  const first = await ctx.start(env);

  await callBoxxyRPC(first.url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockDeploymentFiles(['Read']),
  });

  await callBoxxyRPC(first.url, 'deploy-token-3333', 'versions/put', {
    commit: 'decade',
    files: buildMockDeploymentFiles(['Read'], 'main'),
  });

  await first.stop();
  await ctx.removeStore();

  const second = await ctx.start(env);

  expect(second.replay).toStrictEqual({ kind: 'put' });
});

test('it keeps serving and reports the failure when the kept put is refused', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  await ctx.writeKeptPut(
    JSON.stringify({ commit: 'c0ffee', files: buildMockDeploymentFiles(['Read'], 'main') }),
  );

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));
  const answer = await callBoxxyRPC(started.url, 'owner-token-1111', 'item/list', {});

  expect({ replay: started.replay, answer }).toStrictEqual({
    replay: {
      kind: 'failed',
      message: expect.stringContaining('the put of the kept version answered 400'),
    },
    answer: { status: 200, body: { json: { items: [] } } },
  });
});

test('it starts the public door and answers auth.client.list to the owner token', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(
    buildMockInstallEnv(ctx.dataFolder, {
      BOXXY_DOOR_PUBLIC_URL: 'https://boxxy.example.test',
      BOXXY_DOOR_PORT: '0',
    }),
  );

  invariant(started.doorURL !== undefined, 'the door did not start');

  // the door answers only to its public host
  const headers = { host: 'boxxy.example.test' };

  const metadata = await fetch(`${started.doorURL}/.well-known/oauth-authorization-server`, {
    headers,
  });

  const unsigned = await fetch(`${started.doorURL}/mcp`, { method: 'POST', headers });
  const answer = await callBoxxyRPC(started.url, 'owner-token-1111', 'auth/client/list', {});

  expect({ metadata: metadata.status, unsigned: unsigned.status, answer }).toStrictEqual({
    metadata: 200,
    unsigned: 401,
    answer: { status: 200, body: { json: { clients: [] } } },
  });
});

test('it keeps the door database out of the files the backup copies', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  await ctx.start(
    buildMockInstallEnv(ctx.dataFolder, {
      BOXXY_DOOR_PUBLIC_URL: 'https://boxxy.example.test',
      BOXXY_DOOR_PORT: '0',
    }),
  );

  const names = await ctx.readDataFolder();

  expect({
    doorFolder: names.includes('door'),
    backedUp: names.filter((name) => name.endsWith('.db')),
  }).toStrictEqual({ doorFolder: true, backedUp: ['store.db'] });
});

test('it files an item as the owner through a tool call with a token from a passkey sign-in', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(
    buildMockInstallEnv(ctx.dataFolder, {
      BOXXY_DOOR_PUBLIC_URL: 'https://boxxy.example.test',
      BOXXY_DOOR_PORT: '0',
    }),
  );

  invariant(started.doorURL !== undefined && started.door !== undefined, 'the door did not start');

  await callBoxxyRPC(started.url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockDeploymentFiles(['Read', 'Bash']),
  });

  const authorized = await authorizeTestClient(started.door.auth, { scopes: ['read', 'write'] });

  const answer = await fetch(`${started.doorURL}/mcp`, {
    method: 'POST',
    headers: {
      host: 'boxxy.example.test',
      authorization: `Bearer ${authorized.accessToken}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'boxxy_item_file',
        arguments: {
          type: 'chore',
          key: 'tidy-the-readme',
          title: 'Tidy the README',
          fields: { repo: 'acme/widgets' },
        },
      },
    }),
  });

  const body = await answer.text();
  const filed = await ctx.readFiledBy('tidy-the-readme');

  expect({ status: answer.status, body, filed }).toStrictEqual({
    status: 200,
    body: 'event: message\ndata: {"result":{"content":[{"type":"text","text":"{\\"item\\":\\"tidy-the-readme\\",\\"filed\\":true}"}],"structuredContent":{"item":"tidy-the-readme","filed":true}},"jsonrpc":"2.0","id":1}\n\n',
    filed: [{ by: 'person', who: 'owner' }],
  });
});

test('it refuses auth.client.list to a token the door never issued', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(
    buildMockInstallEnv(ctx.dataFolder, {
      BOXXY_DOOR_PUBLIC_URL: 'https://boxxy.example.test',
      BOXXY_DOOR_PORT: '0',
    }),
  );

  const answer = await callBoxxyRPC(started.url, 'lead-agent-token-2222', 'auth/client/list', {});

  expect(answer).toStrictEqual({
    status: 400,
    body: {
      json: {
        defined: true,
        code: 'owner_only',
        message: "Only the owner manages the public door's sign-in.",
        data: { family: 'refused', next: 'boxxy --help' },
      },
    },
  });
});

test('it stops the public door with the server', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(
    buildMockInstallEnv(ctx.dataFolder, {
      BOXXY_DOOR_PUBLIC_URL: 'https://boxxy.example.test',
      BOXXY_DOOR_PORT: '0',
    }),
  );

  invariant(started.doorURL !== undefined, 'the door did not start');

  await started.stop();

  await expect(
    fetch(`${started.doorURL}/.well-known/oauth-authorization-server`),
  ).rejects.toMatchObject({ code: 'ECONNREFUSED' });
});

test('it starts with no door when neither door variable is set', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));
  const answer = await callBoxxyRPC(started.url, 'owner-token-1111', 'auth/client/list', {});

  expect({
    doorURL: started.doorURL,
    hasDoorDatabase: (await ctx.readDataFolder()).includes('door'),
  }).toStrictEqual({ doorURL: undefined, hasDoorDatabase: false });

  expect(answer).toStrictEqual({
    status: 400,
    body: {
      json: {
        defined: true,
        code: 'auth_not_configured',
        message: 'This server runs without a public door.',
        data: { family: 'unavailable', next: 'boxxy --help' },
      },
    },
  });
});

test.each([
  ['BOXXY_DOOR_PUBLIC_URL', 'https://boxxy.example.test', 'BOXXY_DOOR_PORT'],
  ['BOXXY_DOOR_PORT', '0', 'BOXXY_DOOR_PUBLIC_URL'],
])('it refuses to start with only %s set, and names %s', async (set, value, missing) => {
  const ctx = await setupTest();
  const started = await ctx.startInstall(buildMockInstallEnv(ctx.dataFolder, { [set]: value }));

  expect(started).toStrictEqual({
    kind: 'refused',
    message: `the boxxy server can't start without these variables, which are missing or empty: ${missing}`,
  });

  expect(await ctx.readDataFolder()).toStrictEqual([]);
});

test('it files an item as the caller the imp door gives an imp, under the broker filler bearer', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const impd = await createTestIdentityIssuer({ issuer: 'imp-host-a' });

  const started = await ctx.start(
    buildMockInstallEnv(ctx.dataFolder, {
      BOXXY_IMP_AUDIENCE: 'boxxy.imp.example',
      BOXXY_IMP_ISSUERS: JSON.stringify([impd.document]),
      BOXXY_IMP_CALLERS: JSON.stringify([
        { issuer: 'imp-host-a', id: 'imp-0001', caller: 'lead-agent' },
      ]),
    }),
  );

  await callBoxxyRPC(started.url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockDeploymentFiles(['Read', 'Bash']),
  });

  ctx.setNow(1_800_000_010_000);

  const token = await impd.signToken({
    id: 'imp-0001',
    name: 'lead',
    audience: 'boxxy.imp.example',
    iat: 1_800_000_000,
    exp: 1_800_000_055,
  });

  const answer = await callBoxxyRPC(
    started.url,
    'broker-filler-token',
    'item/file',
    {
      type: 'chore',
      key: 'tidy-the-readme',
      title: 'Tidy the README',
      fields: { repo: 'acme/widgets' },
    },
    { 'imp-identity': token },
  );

  const filed = await ctx.readFiledBy('tidy-the-readme');

  expect({ status: answer.status, filed }).toStrictEqual({
    status: 200,
    filed: [{ by: 'person', who: 'lead-agent' }],
  });
});

test('it files an item as the owner when the owner token comes with a listed imp identity', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const impd = await createTestIdentityIssuer({ issuer: 'imp-host-a' });

  const started = await ctx.start(
    buildMockInstallEnv(ctx.dataFolder, {
      BOXXY_IMP_AUDIENCE: 'boxxy.imp.example',
      BOXXY_IMP_ISSUERS: JSON.stringify([impd.document]),
      BOXXY_IMP_CALLERS: JSON.stringify([
        { issuer: 'imp-host-a', id: 'imp-0001', caller: 'lead-agent' },
      ]),
    }),
  );

  await callBoxxyRPC(started.url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockDeploymentFiles(['Read', 'Bash']),
  });

  ctx.setNow(1_800_000_010_000);

  const token = await impd.signToken({
    id: 'imp-0001',
    name: 'lead',
    audience: 'boxxy.imp.example',
    iat: 1_800_000_000,
    exp: 1_800_000_055,
  });

  const answer = await callBoxxyRPC(
    started.url,
    'owner-token-1111',
    'item/file',
    {
      type: 'chore',
      key: 'tidy-the-readme',
      title: 'Tidy the README',
      fields: { repo: 'acme/widgets' },
    },
    { 'imp-identity': token },
  );

  const filed = await ctx.readFiledBy('tidy-the-readme');

  expect({ status: answer.status, filed }).toStrictEqual({
    status: 200,
    filed: [{ by: 'person', who: 'owner' }],
  });
});

test('it names no caller for a verified imp that the imp list leaves out', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const impd = await createTestIdentityIssuer({ issuer: 'imp-host-a' });

  const started = await ctx.start(
    buildMockInstallEnv(ctx.dataFolder, {
      BOXXY_IMP_AUDIENCE: 'boxxy.imp.example',
      BOXXY_IMP_ISSUERS: JSON.stringify([impd.document]),
      BOXXY_IMP_CALLERS: JSON.stringify([
        { issuer: 'imp-host-a', id: 'imp-0001', caller: 'lead-agent' },
      ]),
    }),
  );

  ctx.setNow(1_800_000_010_000);

  const token = await impd.signToken({
    id: 'imp-0002',
    name: 'lead',
    audience: 'boxxy.imp.example',
    iat: 1_800_000_000,
    exp: 1_800_000_055,
  });

  const answer = await callBoxxyRPC(
    started.url,
    'broker-filler-token',
    'item/list',
    {},
    { 'imp-identity': token },
  );

  expect(answer).toMatchObject({ status: 400, body: { json: { code: 'call_refused' } } });
});

test.each([
  ['expired', { audience: 'boxxy.imp.example', iat: 1_799_999_900, exp: 1_799_999_955 }],
  [
    'addressed to another host',
    { audience: 'boxxy.example.test', iat: 1_800_000_000, exp: 1_800_000_055 },
  ],
])('it refuses a call whose imp identity token is %s', async (_, claims) => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const impd = await createTestIdentityIssuer({ issuer: 'imp-host-a' });

  const started = await ctx.start(
    buildMockInstallEnv(ctx.dataFolder, {
      BOXXY_IMP_AUDIENCE: 'boxxy.imp.example',
      BOXXY_IMP_ISSUERS: JSON.stringify([impd.document]),
      BOXXY_IMP_CALLERS: JSON.stringify([
        { issuer: 'imp-host-a', id: 'imp-0001', caller: 'lead-agent' },
      ]),
    }),
  );

  ctx.setNow(1_800_000_010_000);

  const token = await impd.signToken({ id: 'imp-0001', name: 'lead', ...claims });

  const answer = await callBoxxyRPC(
    started.url,
    'broker-filler-token',
    'item/list',
    {},
    { 'imp-identity': token },
  );

  expect(answer).toMatchObject({
    status: 400,
    body: { json: { code: 'call_refused', message: 'the imp identity token did not verify' } },
  });
});

test('it files an item as the caller the imp door gives an imp while the public door is on', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const impd = await createTestIdentityIssuer({ issuer: 'imp-host-a' });

  const started = await ctx.start(
    buildMockInstallEnv(ctx.dataFolder, {
      BOXXY_DOOR_PUBLIC_URL: 'https://boxxy.example.test',
      BOXXY_DOOR_PORT: '0',
      BOXXY_IMP_AUDIENCE: 'boxxy.imp.example',
      BOXXY_IMP_ISSUERS: JSON.stringify([impd.document]),
      BOXXY_IMP_CALLERS: JSON.stringify([
        { issuer: 'imp-host-a', id: 'imp-0001', caller: 'lead-agent' },
      ]),
    }),
  );

  await callBoxxyRPC(started.url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockDeploymentFiles(['Read', 'Bash']),
  });

  ctx.setNow(1_800_000_010_000);

  const token = await impd.signToken({
    id: 'imp-0001',
    name: 'lead',
    audience: 'boxxy.imp.example',
    iat: 1_800_000_000,
    exp: 1_800_000_055,
  });

  const answer = await callBoxxyRPC(
    started.url,
    'broker-filler-token',
    'item/file',
    {
      type: 'chore',
      key: 'tidy-the-readme',
      title: 'Tidy the README',
      fields: { repo: 'acme/widgets' },
    },
    { 'imp-identity': token },
  );

  const filed = await ctx.readFiledBy('tidy-the-readme');

  expect({ status: answer.status, filed }).toStrictEqual({
    status: 200,
    filed: [{ by: 'person', who: 'lead-agent' }],
  });
});
