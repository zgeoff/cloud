import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openSQLiteStore } from '@boxxy/server/adapters';
import { startSpawn } from '@boxxy/spawn-subprocess';
import { waitFor } from '@zgeoff/testing';
import { createFakeClock } from '@zgeoff/testing/clock';
import invariant from 'tiny-invariant';
import { buildInstallPaths } from './build-install-paths.ts';
import { buildServerParts } from './build-server-parts.ts';
import { createReadTokenKeeper } from './create-read-token-keeper.ts';
import { parseInstallEnv } from './parse-install-env.ts';
import { buildMockInstallEnv } from './test-utils/build-mock-install-env.ts';
import { githubReads, installationTokens } from './test-utils/constants.ts';

// The pinned paths and atc plug-ins read their GitHub token at each call, and the install relies on
// that to hand them each refreshed token: these tests fail on a plug-in that copies the token once.
async function setupTest() {
  const dataFolder = await mkdtemp(path.join(tmpdir(), 'boxxy-parts-'));

  onTestFinished(() => rm(dataFolder, { recursive: true, force: true }));

  const parsed = parseInstallEnv(buildMockInstallEnv(dataFolder));

  invariant(parsed.kind === 'ok', 'the mock environment parses');

  const clock = createFakeClock({ startMs: Date.parse('2026-12-16T10:00:00.000Z') });

  const created = await createReadTokenKeeper(parsed.config.readApp, {
    fetch,
    clock,
    writeLog: () => {},
    writeToken: async () => {},
  });

  invariant(created.kind === 'started', 'the stand-in App mints a token');
  onTestFinished(created.keeper.stop);

  const paths = buildInstallPaths(dataFolder);

  const parts = buildServerParts({
    config: parsed.config,
    paths,
    store: await openSQLiteStore(paths.store),
    pluginEntries: new Map(),
    gitEnv: {},
    fetch,
    evaluatorCommandPrefix: undefined,
    clock,
    spawn: startSpawn,
    readToken: () => created.keeper.token,
  });

  const changedPaths = parts.plugins.find((plugin) => 'changed-paths' in plugin.functions)
    ?.functions['changed-paths'];

  const atcSession = parts.plugins.find((plugin) => 'atc-session' in plugin.hosts)?.hosts[
    'atc-session'
  ];

  invariant(changedPaths !== undefined && atcSession !== undefined, 'the install hosts both');

  return {
    // moves the clock to 15 minutes before the first token expires, and waits for the refresh
    refreshReadToken: async () => {
      clock.advance(45 * 60_000);

      await waitFor(() => {
        invariant(installationTokens.length === 2, 'waiting for the refresh');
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
}

test('it sends the changed-paths function the read token current at each call', async () => {
  const ctx = await setupTest();

  await ctx.runChangedPaths();
  await ctx.refreshReadToken();
  await ctx.runChangedPaths();

  expect(githubReads).toStrictEqual([
    { path: '/repos/acme/widgets/pulls/7', authorization: 'Bearer ghs_stubRead1' },
    { path: '/repos/acme/widgets/pulls/7', authorization: 'Bearer ghs_stubRead2' },
  ]);
});

test("it sends the atc plug-in's default-branch read the read token current at each call", async () => {
  const ctx = await setupTest();

  await ctx.startAtcSession('acme/widgets');
  await ctx.refreshReadToken();
  await ctx.startAtcSession('acme/gadgets');

  expect(githubReads).toStrictEqual([
    { path: '/repos/acme/widgets', authorization: 'Bearer ghs_stubRead1' },
    { path: '/repos/acme/gadgets', authorization: 'Bearer ghs_stubRead2' },
  ]);
});
