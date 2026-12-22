import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PublicDoor } from '@boxxy/auth-oauth';
import type { RunningServer, ServerConfig } from '@boxxy/server';
import { startServer } from '@boxxy/server';
import { openSQLiteStore } from '@boxxy/server/adapters';
import type { Clock } from '@zgeoff/std';
import { buildGitEnv } from './build-git-env.ts';
import { buildInstallPaths } from './build-install-paths.ts';
import type { InstallPaths } from './build-install-paths.ts';
import type { ServerPartsInputs } from './build-server-parts.ts';
import { buildServerParts } from './build-server-parts.ts';
import { deploymentPlugins } from './constants.ts';
import { createReadTokenKeeper } from './create-read-token-keeper.ts';
import type { ReadTokenKeeper, ReadTokenKeeperDependencies } from './create-read-token-keeper.ts';
import { openPublicDoor } from './open-public-door.ts';
import { parseInstallEnv } from './parse-install-env.ts';
import type { LivePutReplay } from './run-live-put-replay.ts';
import { runLivePutReplay } from './run-live-put-replay.ts';
import type { InstallConfig } from './types.ts';

export type StartedInstall =
  | {
      readonly kind: 'started';

      // its stop ends the public door's listener and the read token's refresh too
      readonly server: RunningServer;
      readonly replay: LivePutReplay;

      // the loopback URL the public door listens on, or undefined with the door off
      readonly doorURL: string | undefined;

      // the door itself, for a caller that signs in to it
      readonly door: PublicDoor | undefined;
    }
  | { readonly kind: 'refused'; readonly message: string };

export interface StartInstallDependencies {
  readonly fetch: typeof globalThis.fetch;

  // the folder the plug-ins resolve from, which holds the install's node_modules
  readonly installFolder: string;

  // the command each evaluator runs under; the image passes the bwrap sandbox, and a test on a
  // host with no bwrap passes none
  readonly evaluatorCommandPrefix?: ServerConfig['evaluatorCommandPrefix'];

  // the time the imp door checks each identity token's expiry against, that schedules each refresh
  // of the read token, and that the plug-ins wait on
  readonly clock: Clock;

  // starts the processes the worker plug-ins run
  readonly spawn: ServerPartsInputs['spawn'];

  // writes one log line, such as a failed refresh of the read token
  readonly writeLog: ReadTokenKeeperDependencies['writeLog'];
}

// Starts the server with every part the install picks, or refuses before it touches the volume,
// with a message that names each missing variable, or why the read App minted no token.
export async function startInstall(
  env: Readonly<Record<string, string | undefined>>,
  dependencies: StartInstallDependencies,
): Promise<StartedInstall> {
  const parsed = parseInstallEnv(env);

  if (parsed.kind === 'refused') {
    return parsed;
  }

  const paths = buildInstallPaths(parsed.config.dataFolder);

  const minted = await createReadTokenKeeper(parsed.config.readApp, {
    ...dependencies,
    writeToken: async (token) => {
      // a rename replaces the file whole, so git never reads half a token
      const staged = `${paths.gitToken}.next`;

      // writeFile sets the mode only on a file it creates, so drop any staged file left behind
      await mkdir(path.dirname(paths.gitToken), { recursive: true });
      await rm(staged, { force: true });
      await writeFile(staged, token, { mode: 0o600 });
      await rename(staged, paths.gitToken);
    },
  });

  if (minted.kind === 'refused') {
    return minted;
  }

  const keeper = minted.keeper;

  // a start that fails after the mint leaves no refresh behind
  try {
    return await startServerWithToken(
      parsed.config,
      paths,
      buildGitEnv(env, paths.gitToken),
      keeper,
      dependencies,
    );
  } catch (error) {
    await keeper.stop();

    throw error;
  }
}

async function startServerWithToken(
  config: InstallConfig,
  paths: InstallPaths,
  gitEnv: Readonly<Record<string, string | undefined>>,
  keeper: ReadTokenKeeper,
  dependencies: StartInstallDependencies,
): Promise<StartedInstall> {
  // the JSONL plug-ins create no folder, and each tool expects its HOME to exist
  await Promise.all(
    [
      path.dirname(paths.record),

      paths.noslopHome,
      paths.codexHome,
    ].map((folder) => mkdir(folder, { recursive: true })),
  );

  const store = await openSQLiteStore(paths.store);

  // The server loads its saved live version at start, and a put of the kept input then could put an
  // older version over it, since the server saves a put before the install keeps its input.
  const kept = await store.withTransaction((transaction) => transaction.readKeptVersions([]));

  const hasSavedLive = kept.some((each) => each.live);

  const pluginEntries = new Map(
    deploymentPlugins.map((name) => [name, Bun.resolveSync(name, dependencies.installFolder)]),
  );

  const opened = config.door
    ? await openPublicDoor({ publicURL: config.door.publicURL, dbPath: paths.doorDatabase })
    : undefined;

  const server = await startServer(
    buildServerParts({
      config: config,
      paths,
      store,
      pluginEntries,
      fetch: dependencies.fetch,
      evaluatorCommandPrefix: dependencies.evaluatorCommandPrefix,
      door: opened?.door,
      clock: dependencies.clock,
      spawn: dependencies.spawn,
      readToken: () => keeper.token,
      gitEnv,
      writeLog: dependencies.writeLog,
    }),
  );

  const serving = opened && config.door ? opened.serve(server, config.door.port) : undefined;

  const replay: LivePutReplay = hasSavedLive
    ? { kind: 'restored' }
    : await runLivePutReplay({
        url: `http://127.0.0.1:${new URL(server.url).port}`,
        token: config.callerTokens.deploy,
        file: paths.livePut,
        fetch: dependencies.fetch,
      });

  return {
    kind: 'started',
    server: {
      ...server,
      // the door stops answering before the server stops
      stop: async () => {
        // cancels the next refresh at once; its wait for one in flight holds up neither stop below
        const refreshEnded = keeper.stop();

        try {
          await serving?.stop();
          await server.stop();
        } finally {
          await refreshEnded;
        }
      },
    },
    replay,
    doorURL: serving?.url,
    door: opened?.door,
  };
}
