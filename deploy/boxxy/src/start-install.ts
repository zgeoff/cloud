import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { PublicDoor } from '@boxxy/auth-oauth';
import type { RunningServer, ServerConfig } from '@boxxy/server';
import { startServer } from '@boxxy/server';
import { openSQLiteStore } from '@boxxy/server/adapters';
import type { Clock } from '@zgeoff/std';
import { buildInstallPaths } from './build-install-paths.ts';
import { buildServerParts } from './build-server-parts.ts';
import { deploymentPlugins } from './constants.ts';
import { openPublicDoor } from './open-public-door.ts';
import { parseInstallEnv } from './parse-install-env.ts';
import type { LivePutReplay } from './run-live-put-replay.ts';
import { runLivePutReplay } from './run-live-put-replay.ts';

export type StartedInstall =
  | {
      readonly kind: 'started';

      // its stop ends the public door's listener too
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

  // the time the imp door checks each identity token's expiry against
  readonly clock: Pick<Clock, 'now'>;
}

// Starts the server with every part the install picks, or refuses with a message that names each
// missing variable before it touches the volume.
export async function startInstall(
  env: Readonly<Record<string, string | undefined>>,
  dependencies: StartInstallDependencies,
): Promise<StartedInstall> {
  const parsed = parseInstallEnv(env);

  if (parsed.kind === 'refused') {
    return parsed;
  }

  const paths = buildInstallPaths(parsed.config.dataFolder);

  // the JSONL plug-ins create no folder, and each tool expects its HOME to exist
  await Promise.all(
    [
      path.dirname(paths.record),

      paths.agentHome,
      paths.noslopHome,
      paths.codexHome,
    ].map((folder) => mkdir(folder, { recursive: true })),
  );

  const store = await openSQLiteStore(paths.store);

  const pluginEntries = new Map(
    deploymentPlugins.map((name) => [name, Bun.resolveSync(name, dependencies.installFolder)]),
  );

  const opened = parsed.config.door
    ? await openPublicDoor({ publicURL: parsed.config.door.publicURL, dbPath: paths.doorDatabase })
    : undefined;

  const server = await startServer(
    buildServerParts({
      config: parsed.config,
      paths,
      store,
      pluginEntries,
      fetch: dependencies.fetch,
      evaluatorCommandPrefix: dependencies.evaluatorCommandPrefix,
      door: opened?.door,
      clock: dependencies.clock,
    }),
  );

  const serving =
    opened && parsed.config.door ? opened.serve(server, parsed.config.door.port) : undefined;

  const replay = await runLivePutReplay({
    url: `http://127.0.0.1:${new URL(server.url).port}`,
    token: parsed.config.callerTokens.deploy,
    file: paths.livePut,
    fetch: dependencies.fetch,
  });

  return {
    kind: 'started',
    server: serving
      ? {
          ...server,
          // the door stops answering before the server stops
          stop: async () => {
            await serving.stop();
            await server.stop();
          },
        }
      : server,
    replay,
    doorURL: serving?.url,
    door: opened?.door,
  };
}
