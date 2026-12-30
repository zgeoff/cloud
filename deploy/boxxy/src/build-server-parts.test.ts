import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServer } from '@boxxy/server';
import { openSQLiteStore } from '@boxxy/server/adapters';
import { startSpawn } from '@boxxy/spawn-subprocess';
import { waitFor } from '@zgeoff/testing';
import { createFakeClock } from '@zgeoff/testing/clock';
import { createFakeGitHub } from '@zgeoff/testing/github';
import { HttpResponse, http } from 'msw';
import invariant from 'tiny-invariant';
import { buildInstallPaths } from './build-install-paths.ts';
import { buildServerParts } from './build-server-parts.ts';
import { createReadTokenKeeper } from './create-read-token-keeper.ts';
import { parseInstallEnv } from './parse-install-env.ts';
import { buildImpdListHandler } from './test-utils/build-impd-list-handler.ts';
import { buildMockInstallEnv } from './test-utils/build-mock-install-env.ts';
import { callBoxxyRPC } from './test-utils/call-boxxy-rpc.ts';
import { network } from './test-utils/network.ts';
import { seedReadApp } from './test-utils/seed-read-app.ts';

// The pinned paths and atc plug-ins read their GitHub token at each call, and the install relies on
// that to hand them each refreshed token: these tests fail on a plug-in that copies the token once.
interface PartsOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly writeLog?: (entry: Readonly<Record<string, string>>) => void;
}

async function setupTest() {
  const dataFolder = await mkdtemp(path.join(tmpdir(), 'boxxy-parts-'));

  onTestFinished(() => rm(dataFolder, { recursive: true, force: true }));

  const clock = createFakeClock({ startMs: Date.parse('2026-12-16T10:00:00.000Z') });
  const github = createFakeGitHub({ clock });
  const impdAuthorizations: (string | null)[] = [];

  network.use(
    ...github.handlers,
    buildImpdListHandler((authorization) => {
      impdAuthorizations.push(authorization);
    }),
  );

  // mints the read App's first token, so a test seeds that App before it
  const startParts = async (options: PartsOptions = {}) => {
    const parsed = parseInstallEnv(buildMockInstallEnv(dataFolder, options.env));

    invariant(parsed.kind === 'ok', 'the mock environment parses');

    const created = await createReadTokenKeeper(parsed.config.readApp, {
      fetch,
      clock,
      writeLog: () => {},
    });

    invariant(created.kind === 'started', 'the read App mints a token');
    onTestFinished(created.keeper.stop);

    const paths = buildInstallPaths(dataFolder);

    const parts = buildServerParts({
      config: parsed.config,
      paths,
      store: await openSQLiteStore(paths.store),
      pluginEntries: new Map(),
      fetch,
      evaluatorCommandPrefix: undefined,
      clock,
      spawn: startSpawn,
      readToken: () => created.keeper.token,
      writeLog: options.writeLog ?? (() => {}),
    });

    const changedPaths = parts.plugins.find((plugin) => 'changed-paths' in plugin.functions)
      ?.functions['changed-paths'];

    const atcSession = parts.plugins.find((plugin) => 'atc-session' in plugin.hosts)?.hosts[
      'atc-session'
    ];

    invariant(changedPaths !== undefined && atcSession !== undefined, 'the install hosts both');

    return {
      parts,
      impdAuthorizations,

      // moves the clock to 15 minutes before the first token expires, and waits for the refresh
      refreshReadToken: async () => {
        const held = created.keeper.token;

        clock.advance(45 * 60_000);

        await waitFor(() => {
          invariant(created.keeper.token !== held, 'waiting for the refresh');
        });
      },

      // the changed-paths function on a pull request whose head has moved, which reads the pull
      // request alone
      runChangedPaths: () =>
        changedPaths.run(
          { pullRequest: { repo: 'acme/widgets', number: 7 }, head: 'beef' },
          {
            settings: {},
            signal: new AbortController().signal,
            attemptId: 'attempt-paths',
            timeoutMinutes: null,
            try: null,
          },
        ),

      // an atc-session start on the repo, which reads its default branch before it spawns; the spawn
      // itself finds no gateway
      startAtcSession: (repo: string) =>
        atcSession.start({
          attemptId: `attempt-${repo}`,
          step: 'build',
          function: null,
          settings: {
            agent: 'boxxy-read',
            target: 'geoffcloud',
            model: 'opus',
            effort: 'low',
            prompt: 'prompt.liquid',
            skills: [],
            tools: [],
          },
          pluginSettings: null,
          files: { 'prompt.liquid': 'Tidy the README' },
          input: {},
          outcomes: { type: 'object' },
          context: { item: 'tidy-the-readme', title: 'Tidy the README', fields: { repo } },
          continues: null,
          try: null,
          rerun: null,
        }),
    };
  };

  return { github, startParts };
}

test('it sends the changed-paths function the read token current at each call', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first', 'ghs_second'] });

  const install = await ctx.startParts();

  ctx.github.repos.seed({ fullName: 'acme/widgets', private: true, files: { 'README.md': '' } });
  ctx.github.pulls.seed({ repo: 'acme/widgets', number: 7, files: { 'README.md': 'Widgets' } });

  await install.runChangedPaths();
  await install.refreshReadToken();
  await install.runChangedPaths();

  expect(
    ctx.github.requests
      .filter((sent) => sent.method === 'GET')
      .map((sent) => ({ path: sent.path, authorization: sent.headers['authorization'] })),
  ).toStrictEqual([
    { path: '/repos/acme/widgets/pulls/7', authorization: 'Bearer ghs_first' },
    { path: '/repos/acme/widgets/pulls/7', authorization: 'Bearer ghs_second' },
  ]);
});

test("it sends the atc plug-in's default-branch read the read token current at each call", async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github, { tokens: ['ghs_first', 'ghs_second'] });

  const install = await ctx.startParts();

  ctx.github.repos.seed({ fullName: 'acme/widgets', private: true });
  ctx.github.repos.seed({ fullName: 'acme/gadgets', private: true });

  await install.startAtcSession('acme/widgets');
  await install.refreshReadToken();
  await install.startAtcSession('acme/gadgets');

  expect(
    ctx.github.requests
      .filter((sent) => sent.method === 'GET')
      .map((sent) => ({ path: sent.path, authorization: sent.headers['authorization'] })),
  ).toStrictEqual([
    { path: '/repos/acme/widgets', authorization: 'Bearer ghs_first' },
    { path: '/repos/acme/gadgets', authorization: 'Bearer ghs_second' },
  ]);
});

test('it adds the pepys feed with the private API address, and the sink with the ingest address', async () => {
  const feedReads: string[] = [];
  const sinkPosts: string[] = [];

  network.use(
    http.get('http://pepys-api.test:8081/*', (info) => {
      feedReads.push(info.request.url);

      return HttpResponse.error();
    }),
    http.post('http://pepys-ingest.test:8080/*', (info) => {
      sinkPosts.push(info.request.url);

      return HttpResponse.json({ status: 'stored' });
    }),
  );

  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const install = await ctx.startParts({
    env: {
      BOXXY_PEPYS_API_URL: 'http://pepys-api.test:8081',
      BOXXY_PEPYS_URL: 'http://pepys-ingest.test:8080',
    },
  });

  const feeds = install.parts.plugins.flatMap((plugin) => Object.entries(plugin.feeds ?? {}));

  expect(feeds.map(([name]) => name)).toStrictEqual(['alert-firing', 'workflow-failing']);

  const running = feeds
    .find(([name]) => name === 'workflow-failing')?.[1]
    .start(() => Promise.reject(new Error('no event')));

  invariant(running !== undefined, 'the feed starts');
  onTestFinished(() => running.stop());

  await waitFor(() => {
    invariant(feedReads.length > 0, 'waiting for the feed to read pepys');
  });

  const sink = install.parts.plugins
    .flatMap((plugin) => plugin.sinks ?? [])
    .find((s) => s.name === 'pepys');

  invariant(sink !== undefined, 'the install adds the pepys sink');

  await sink.send([]);

  expect({ feedReads: feedReads.slice(0, 1), sinkPosts }).toStrictEqual({
    feedReads: ['http://pepys-api.test:8081/rpc/feeds/github_workflow_status'],
    sinkPosts: [expect.stringMatching(/^http:\/\/pepys-ingest\.test:8080\//u)],
  });
});

test("it logs the pepys feed's lines through the install's log writer", async () => {
  network.use(http.get('http://pepys-api.test:8081/*', () => HttpResponse.error()));

  const entries: Record<string, string>[] = [];

  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const install = await ctx.startParts({
    env: { BOXXY_PEPYS_API_URL: 'http://pepys-api.test:8081' },
    writeLog: (entry) => {
      entries.push({ ...entry });
    },
  });

  const running = install.parts.plugins
    .flatMap((plugin) => Object.entries(plugin.feeds ?? {}))
    .find(([name]) => name === 'workflow-failing')?.[1]
    .start(() => Promise.reject(new Error('no event')));

  invariant(running !== undefined, 'the feed starts');
  onTestFinished(() => running.stop());

  await waitFor(() => {
    invariant(entries.length > 0, 'waiting for the feed to log');
  });

  expect(entries[0]).toStrictEqual({
    level: 'info',
    message: expect.stringContaining("pepys feed: can't reach pepys"),
  });
});

test("it leaves the pepys feed out when the private API's address is disabled", async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const install = await ctx.startParts({ env: { BOXXY_PEPYS_API_URL: 'disabled' } });

  expect(install.parts.plugins.flatMap((plugin) => Object.keys(plugin.feeds ?? {}))).toStrictEqual([
    'alert-firing',
  ]);
});

test('it keeps the pepys sink while the feed is left out, and the feed while the sink is left out', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const feedOnly = await ctx.startParts({ env: { BOXXY_PEPYS_URL: 'disabled' } });
  const sinkOnly = await ctx.startParts({ env: { BOXXY_PEPYS_API_URL: 'disabled' } });

  const pepysPlugins = (parts: typeof feedOnly.parts) =>
    parts.plugins.map((plugin) => plugin.plugin.name).filter((name) => name.includes('pepys'));

  expect({
    feedOnly: pepysPlugins(feedOnly.parts),
    sinkOnly: pepysPlugins(sinkOnly.parts),
  }).toStrictEqual({
    feedOnly: ['boxxy-pepys-feed'],
    sinkOnly: ['boxxy-pepys'],
  });
});

test('it hosts the noslop-imp worker and no process worker', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.startParts();

  const hosts = started.parts.plugins.flatMap((plugin) => Object.keys(plugin.hosts));

  expect(hosts.filter((name) => name === 'noslop-imp' || name === 'proc')).toStrictEqual([
    'noslop-imp',
  ]);
});

test("it lists impd's imps with the install's impd token as soon as it has the noslop-imp worker", async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const started = await ctx.startParts();

  await waitFor(() => {
    invariant(started.impdAuthorizations.length > 0, 'waiting for the list');
  });

  expect(started.impdAuthorizations).toStrictEqual(['Bearer impd-token-8888']);
});

test('it polls Grafana and calls boxxy over loopback with separate tokens', async () => {
  const ctx = await setupTest();

  const requests: { url: string; authorization: string | null }[] = [];
  const logged = Promise.withResolvers<Readonly<Record<string, string>>>();

  const boxxy = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      requests.push({ url: request.url, authorization: request.headers.get('authorization') });

      return Response.json({ json: { items: [] } });
    },
  });

  onTestFinished(() => boxxy.stop(true));
  seedReadApp(ctx.github);

  network.use(
    http.get(
      'http://grafana.example.test/api/alertmanager/grafana/api/v2/alerts',
      ({ request }) => {
        requests.push({ url: request.url, authorization: request.headers.get('authorization') });

        return HttpResponse.json([]);
      },
    ),
  );

  const install = await ctx.startParts({
    env: {
      BOXXY_PORT: String(boxxy.port),
      BOXXY_ALERT_FEED_GRAFANA_URL: 'http://grafana.example.test',
      BOXXY_ALERT_FEED_GRAFANA_TOKEN: 'grafana-viewer',
      BOXXY_ALERT_FEED_TOKEN: 'boxxy-feed',
    },
    writeLog: (entry) => {
      if (entry['message']?.startsWith('alert feed: read Grafana,')) {
        logged.resolve(entry);
      }
    },
  });

  const feed = install.parts.plugins.find((plugin) => plugin.plugin.name === 'boxxy-alert-feed')
    ?.feeds?.['alert-firing'];

  invariant(feed, 'the install hosts the alert feed');

  const running = feed.start(() => Promise.reject(new Error('no firing alerts')));

  onTestFinished(() => running.stop());

  expect({ entry: await logged.promise, requests }).toStrictEqual({
    entry: { level: 'info', message: 'alert feed: read Grafana, 0 agent alerts firing' },
    requests: [
      { url: `${boxxy.url.origin}/rpc/item/list`, authorization: 'Bearer boxxy-feed' },
      {
        url: 'http://grafana.example.test/api/alertmanager/grafana/api/v2/alerts?active=true&silenced=true&inhibited=true&filter=acts%3D%22agent%22',
        authorization: 'Bearer grafana-viewer',
      },
    ],
  });
});

test('it refuses a draft put to the alert feed bearer', async () => {
  const ctx = await setupTest();

  seedReadApp(ctx.github);

  const { parts } = await ctx.startParts({
    env: {
      BOXXY_PORT: '8080',
      BOXXY_ALERT_FEED_GRAFANA_URL: 'http://grafana.example.test',
      BOXXY_ALERT_FEED_GRAFANA_TOKEN: 'grafana-viewer',
      BOXXY_ALERT_FEED_TOKEN: 'boxxy-feed',
    },
  });

  const server = await startServer({
    ...parts,
    config: { ...parts.config, port: 0 },
    plugins: [],
  });

  onTestFinished(() => server.stop());

  const url = server.url.replace('0.0.0.0', '127.0.0.1');

  const answer = await callBoxxyRPC(url, 'boxxy-feed', 'draft/put', {
    baseCommit: 'c0ffee',
    files: {},
  });

  expect(answer).toStrictEqual({
    status: 400,
    body: {
      json: {
        defined: true,
        code: 'call_refused',
        message:
          'the alert feed caller may call only item.list, item.why, history.pull, item.close and item.send',
        data: { next: 'boxxy --help', family: 'refused' },
      },
    },
  });
});
