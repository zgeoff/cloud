import type { PublicDoor } from '@boxxy/auth-oauth';
import { github } from '@boxxy/github/server';
import { reporterJsonl } from '@boxxy/reporter-jsonl/server';
import type { ServerParts } from '@boxxy/server';
import { createBunBundler, tokenAuth } from '@boxxy/server/adapters';
import { sinkJsonl } from '@boxxy/sink-jsonl/server';
import type { startSpawn } from '@boxxy/spawn-subprocess';
import { alertFeedCaller } from '@zgeoff/boxxy-alert-feed';
import { alertFeed } from '@zgeoff/boxxy-alert-feed/server';
import { atc } from '@zgeoff/boxxy-atc/server';
import { makeImpAuthMiddleware } from '@zgeoff/boxxy-imp-auth/server';
import { noslop } from '@zgeoff/boxxy-noslop/server';
import { makePasskeyMiddleware } from '@zgeoff/boxxy-passkey/server';
import { paths } from '@zgeoff/boxxy-paths/server';
import { pepysFeed } from '@zgeoff/boxxy-pepys-feed/server';
import { pepysSink } from '@zgeoff/boxxy-pepys/server';
import type { Clock } from '@zgeoff/std';
import { buildAlertFeedOff } from './build-alert-feed-off.ts';
import type { InstallPaths } from './build-install-paths.ts';
import { buildNoslopImpConfig } from './build-noslop-imp-config.ts';
import { makeLivePutKeeper } from './make-live-put-keeper.ts';
import { refuseAlertFeedBeyondItemWork } from './refuse-alert-feed-beyond-item-work.ts';
import { refuseDeployBeyondPut } from './refuse-deploy-beyond-put.ts';
import type { InstallConfig } from './types.ts';

export interface ServerPartsInputs {
  readonly config: InstallConfig;
  readonly paths: InstallPaths;
  readonly store: ServerParts['store'];

  // each plug-in hq's deployment imports, by package name, to its declaration entry's file
  readonly pluginEntries: ReadonlyMap<string, string>;
  readonly fetch: typeof globalThis.fetch;
  readonly evaluatorCommandPrefix: ServerParts['config']['evaluatorCommandPrefix'];

  // the public door that serves the MCP tools; undefined leaves the door off
  readonly door?: PublicDoor;

  // the time the imp door checks each identity token's expiry against, and the plug-ins' clock
  readonly clock: Clock;

  // starts the noslop commands that the `noslop-imp` worker runs in the pod
  readonly spawn: typeof startSpawn;

  // the read App's current installation token
  readonly readToken: () => string;

  // writes one log line, as the pepys feed reports a lost or regained connection, and the
  // `noslop-imp` worker an imp it could not list or remove
  readonly writeLog: (entry: Readonly<Record<string, string>>) => void;
}

// Every part the server starts with. It accepts drafts only with a sandbox to run each evaluator
// under, which the image's entry passes.
export function buildServerParts(inputs: ServerPartsInputs): ServerParts {
  const config = inputs.config;

  return {
    config: inputs.evaluatorCommandPrefix
      ? {
          hostname: '0.0.0.0',
          port: config.port,
          drafts: 'accepted',
          evaluatorCommandPrefix: inputs.evaluatorCommandPrefix,
        }
      : { hostname: '0.0.0.0', port: config.port, drafts: 'refused' },
    store: inputs.store,
    bundler: createBunBundler({ plugins: inputs.pluginEntries }),
    // tokenAuth passes a token it doesn't know, such as the broker's filler bearer or the door's
    // OAuth tokens. The imp door skips a call that tokenAuth named, so a caller token wins.
    ...(inputs.door ? { authDoor: inputs.door } : {}),
    middleware: [
      tokenAuth({
        tokens: {
          ...config.callerTokens,
          ...(config.alertFeed === undefined
            ? {}
            : { [alertFeedCaller]: config.alertFeed.boxxyToken }),
        },
      }),
      makeImpAuthMiddleware(config.impDoor, inputs.clock),
      ...(inputs.door ? [makePasskeyMiddleware(inputs.door), inputs.door.middleware] : []),
      refuseDeployBeyondPut,
      refuseAlertFeedBeyondItemWork,
      makeLivePutKeeper(inputs.paths.livePut),
    ],
    plugins: [
      noslop(buildNoslopImpConfig(config, inputs.paths), {
        clock: inputs.clock,
        fetch: inputs.fetch,
        spawn: inputs.spawn,
        log: (line) => {
          inputs.writeLog({ level: 'error', message: line });
        },
      }),
      github(
        { app: config.githubApp, repos: config.repos, fetch: inputs.fetch },
        { clock: inputs.clock },
      ),
      // each plug-in reads its token at each call, so a getter hands it the token current then
      paths({
        fetch: inputs.fetch,
        get token() {
          return inputs.readToken();
        },
      }),
      atc({
        url: config.atc.url,
        token: config.atc.token,
        skillsRoot: config.atc.skillsRoot,
        repos: config.repos,
        fetch: inputs.fetch,
        get githubToken() {
          return inputs.readToken();
        },
      }),
      config.alertFeed === undefined
        ? buildAlertFeedOff()
        : alertFeed({
            grafana: config.alertFeed.grafana,
            boxxy: { url: `http://127.0.0.1:${config.port}`, token: config.alertFeed.boxxyToken },
            fetch: inputs.fetch,
            clock: inputs.clock,
            log: (line) => {
              inputs.writeLog({ level: 'info', message: line });
            },
          }),
      reporterJsonl({ path: inputs.paths.reports }),
      sinkJsonl({ path: inputs.paths.record }),
      ...(config.pepys.url === 'disabled'
        ? []
        : [
            pepysSink({
              url: config.pepys.url,
              token: config.pepys.token,
              fetch: inputs.fetch,
            }),
          ]),
      ...(config.pepys.apiURL === 'disabled'
        ? []
        : [
            pepysFeed({
              url: config.pepys.apiURL,
              repos: config.repos,
              fetch: inputs.fetch,
              clock: inputs.clock,
              log: (line) => {
                inputs.writeLog({ level: 'info', message: line });
              },
            }),
          ]),
    ],
  };
}
