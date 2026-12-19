import type { PublicDoor } from '@boxxy/auth-oauth';
import { github } from '@boxxy/github/server';
import { reporterJsonl } from '@boxxy/reporter-jsonl/server';
import type { ServerParts } from '@boxxy/server';
import { createBunBundler, tokenAuth } from '@boxxy/server/adapters';
import { sinkJsonl } from '@boxxy/sink-jsonl/server';
import type { WorkerAgentSdkDependencies } from '@boxxy/worker-agent-sdk/server';
import { workerAgentSdk } from '@boxxy/worker-agent-sdk/server';
import { workerProcess } from '@boxxy/worker-process/server';
import { atc } from '@zgeoff/boxxy-atc/server';
import { makeImpAuthMiddleware } from '@zgeoff/boxxy-imp-auth/server';
import { buildNoslopReviewBody } from '@zgeoff/boxxy-noslop/server';
import { makePasskeyMiddleware } from '@zgeoff/boxxy-passkey/server';
import { paths } from '@zgeoff/boxxy-paths/server';
import { pepysFeed } from '@zgeoff/boxxy-pepys-feed/server';
import { pepysSink } from '@zgeoff/boxxy-pepys/server';
import type { Clock } from '@zgeoff/std';
import type { InstallPaths } from './build-install-paths.ts';
import { buildNoslopEnv } from './build-noslop-env.ts';
import { agentName, agentSteps, agentTools } from './constants.ts';
import { makeLivePutKeeper } from './make-live-put-keeper.ts';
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

  // starts the processes the worker plug-ins run, such as git and noslop
  readonly spawn: WorkerAgentSdkDependencies['spawn'];

  // the read App's current installation token
  readonly readToken: () => string;

  // the environment the worker plug-ins run git in, with the read token's credential helper
  readonly gitEnv: Readonly<Record<string, string | undefined>>;

  // writes one log line, as the pepys feed reports a lost or regained connection
  readonly writeLog: (entry: Readonly<Record<string, string>>) => void;
}

// Every part the server starts with. It accepts drafts only with a sandbox to run each evaluator
// under, which the image's entry passes. The agent and noslop each get only the environment named
// here.
export function buildServerParts(inputs: ServerPartsInputs): ServerParts {
  const config = inputs.config;

  const noslopReviewBody = buildNoslopReviewBody(
    { env: buildNoslopEnv(config, inputs.paths) },
    { spawn: inputs.spawn },
  );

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
      tokenAuth({ tokens: config.callerTokens }),
      makeImpAuthMiddleware(config.impDoor, inputs.clock),
      ...(inputs.door ? [makePasskeyMiddleware(inputs.door), inputs.door.middleware] : []),
      refuseDeployBeyondPut,
      makeLivePutKeeper(inputs.paths.livePut),
    ],
    plugins: [
      workerAgentSdk(
        {
          root: inputs.paths.agentRoot,
          agents: {
            [agentName]: {
              env: {
                PATH: config.path,
                HOME: inputs.paths.agentHome,
                CLAUDE_CODE_OAUTH_TOKEN: config.claudeToken,
              },
              tools: agentTools,
              steps: agentSteps,
              repos: config.repos,
            },
          },
        },
        { clock: inputs.clock, spawn: inputs.spawn, gitEnv: inputs.gitEnv },
      ),
      workerProcess(
        { root: inputs.paths.processRoot, processes: [noslopReviewBody] },
        { clock: inputs.clock, spawn: inputs.spawn, gitEnv: inputs.gitEnv },
      ),
      github(
        { app: config.githubApp, repos: config.repos, fetch: inputs.fetch },
        { clock: inputs.clock },
      ),
      // each plug-in reads its token at each call, so a getter hands it the token current then
      paths({
        get token() {
          return inputs.readToken();
        },
      }),
      atc({
        url: config.atc.url,
        token: config.atc.token,
        skillsRoot: config.atc.skillsRoot,
        fetch: inputs.fetch,
        get githubToken() {
          return inputs.readToken();
        },
      }),
      reporterJsonl({ path: inputs.paths.reports }),
      sinkJsonl({ path: inputs.paths.record }),
      ...(config.pepys.url === 'disabled'
        ? []
        : [pepysSink({ url: config.pepys.url, token: config.pepys.token })]),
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
