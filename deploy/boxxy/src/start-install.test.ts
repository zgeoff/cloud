import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import invariant from 'tiny-invariant';
import type { LivePutReplay } from './run-live-put-replay.ts';
import { startInstall } from './start-install.ts';
import { buildMockAtcDeploymentFiles } from './test-utils/build-mock-atc-deployment-files.ts';
import { buildMockDeploymentFiles } from './test-utils/build-mock-deployment-files.ts';
import { buildMockInstallEnv } from './test-utils/build-mock-install-env.ts';
import { callBoxxyRPC } from './test-utils/call-boxxy-rpc.ts';

async function setupTest() {
  const dataFolder = await mkdtemp(path.join(tmpdir(), 'boxxy-install-'));

  const installFolder = path.join(import.meta.dir, '..');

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
  }> => {
    const started = await startInstall(env, { fetch, installFolder });

    invariant(started.kind === 'started', 'the install refused to start');

    let stopping: Promise<void> | undefined;
    const stop = (): Promise<void> => (stopping ??= started.server.stop());

    onTestFinished(stop);

    return {
      url: started.server.url.replace('0.0.0.0', '127.0.0.1'),
      stop,
      replay: started.replay,
      doorURL: started.doorURL,
    };
  };

  return {
    dataFolder,
    start,
    startInstall: (env: Record<string, string | undefined>) =>
      startInstall(env, { fetch, installFolder }),
    readDataFolder: () => readdir(dataFolder),
    writeKeptPut: (text: string) => Bun.write(path.join(dataFolder, 'live-put.json'), text),
  };
}

test('it puts a version with every part hosted when the deploy caller calls versions.put', async () => {
  const ctx = await setupTest();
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

test('it refuses a draft when it starts with no sandbox for the evaluator', async () => {
  const ctx = await setupTest();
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
    const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

    const url = started.url;

    const answer = await callBoxxyRPC(url, token, 'item/list', {});

    expect(answer).toStrictEqual({ status: 200, body: { json: { items: [] } } });
  },
);

test('it refuses a call whose token names no caller', async () => {
  const ctx = await setupTest();
  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  const url = started.url;

  const answer = await callBoxxyRPC(url, 'not-a-token', 'item/list', {});

  expect(answer).toMatchObject({ status: 400, body: { json: { code: 'call_refused' } } });
});

test("it refuses a put whose agent recipe names a tool past the boxxy agent's", async () => {
  const ctx = await setupTest();
  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  const url = started.url;

  const answer = await callBoxxyRPC(url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockDeploymentFiles(['Read', 'NotebookEdit']),
  });

  expect(answer).toMatchObject({
    status: 400,
    body: {
      json: {
        code: 'version_refused',
        message: expect.stringContaining("the tool NotebookEdit is outside agent boxxy's tools"),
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

test('it files an item after a restart on the version put before it', async () => {
  const ctx = await setupTest();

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
    replay: { kind: 'put' },
    status: 200,
  });
});

test('it starts with no live version when it has never kept a put', async () => {
  const ctx = await setupTest();
  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));

  expect(started.replay).toStrictEqual({ kind: 'none' });
});

test('it keeps the last passing put, not a later refused one', async () => {
  const ctx = await setupTest();

  const env = buildMockInstallEnv(ctx.dataFolder);

  const first = await ctx.start(env);

  await callBoxxyRPC(first.url, 'deploy-token-3333', 'versions/put', {
    commit: 'c0ffee',
    files: buildMockDeploymentFiles(['Read']),
  });

  await callBoxxyRPC(first.url, 'deploy-token-3333', 'versions/put', {
    commit: 'decade',
    files: buildMockDeploymentFiles(['Read', 'NotebookEdit']),
  });

  await first.stop();

  const second = await ctx.start(env);

  expect(second.replay).toStrictEqual({ kind: 'put' });
});

test('it keeps serving and reports the failure when the kept put is refused', async () => {
  const ctx = await setupTest();

  await ctx.writeKeptPut(
    JSON.stringify({ commit: 'c0ffee', files: buildMockDeploymentFiles(['NotebookEdit']) }),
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

const doorEnv = { BOXXY_DOOR_PUBLIC_URL: 'https://boxxy.example.test', BOXXY_DOOR_PORT: '0' };

test('it starts the public door and answers auth.listClients to the owner token', async () => {
  const ctx = await setupTest();
  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder, doorEnv));

  invariant(started.doorURL !== undefined, 'the door did not start');

  // the door answers only to its public host
  const headers = { host: 'boxxy.example.test' };

  const metadata = await fetch(`${started.doorURL}/.well-known/oauth-authorization-server`, {
    headers,
  });

  const unsigned = await fetch(`${started.doorURL}/mcp`, { method: 'POST', headers });
  const answer = await callBoxxyRPC(started.url, 'owner-token-1111', 'auth/listClients', {});

  expect({ metadata: metadata.status, unsigned: unsigned.status, answer }).toStrictEqual({
    metadata: 200,
    unsigned: 401,
    answer: { status: 200, body: { json: { clients: [] } } },
  });
});

test('it refuses auth.listClients to a token the door never issued', async () => {
  const ctx = await setupTest();
  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder, doorEnv));
  const answer = await callBoxxyRPC(started.url, 'lead-agent-token-2222', 'auth/listClients', {});

  expect(answer.status).not.toBe(200);
});

test('it stops the public door with the server', async () => {
  const ctx = await setupTest();
  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder, doorEnv));

  invariant(started.doorURL !== undefined, 'the door did not start');

  await started.stop();

  const reached = await fetch(`${started.doorURL}/.well-known/oauth-authorization-server`).then(
    () => true,
    () => false,
  );

  expect(reached).toBe(false);
});

test('it starts with no door when neither door variable is set', async () => {
  const ctx = await setupTest();
  const started = await ctx.start(buildMockInstallEnv(ctx.dataFolder));
  const answer = await callBoxxyRPC(started.url, 'owner-token-1111', 'auth/listClients', {});

  expect({
    doorURL: started.doorURL,
    hasDoorDatabase: (await ctx.readDataFolder()).includes('door.db'),
  }).toStrictEqual({ doorURL: undefined, hasDoorDatabase: false });

  expect(answer.status).not.toBe(200);
});

test.each([
  ['BOXXY_DOOR_PUBLIC_URL', 'BOXXY_DOOR_PORT'],
  ['BOXXY_DOOR_PORT', 'BOXXY_DOOR_PUBLIC_URL'],
])('it refuses to start with only %s set, and names %s', async (set, missing) => {
  const ctx = await setupTest();

  const started = await ctx.startInstall(
    buildMockInstallEnv(ctx.dataFolder, { [set]: doorEnv[set as keyof typeof doorEnv] }),
  );

  expect(started).toStrictEqual({
    kind: 'refused',
    message: `the boxxy server can't start without these variables, which are missing or empty: ${missing}`,
  });

  expect(await ctx.readDataFolder()).toStrictEqual([]);
});
