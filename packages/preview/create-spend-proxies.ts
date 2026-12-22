import { join } from 'node:path';
import type { BackgroundWork, Clock } from '@zgeoff/std';
import type { Actor } from 'xstate';
import { createActor } from 'xstate';
import { z } from 'zod';
import type { ProxyProcess, SpendProxyIO } from './build-spend-proxy-io.ts';
import { countingProxyConfigSchema } from './counting-proxy-config-schema.ts';
import type { RunningProxy } from './proxy-machine.ts';
import { proxyMachine } from './proxy-machine.ts';
import type { SpendSettings } from './types.ts';

export interface ProxyHold {
  readonly origin: string;
  readonly release: () => void;
}

export interface SpendProxies {
  // the loopback origin of the imp's counting proxy, which starts when none runs; the idle sweep
  // leaves the proxy alone until the call releases its hold
  readonly holdProxy: (imp: string) => Promise<ProxyHold>;

  // stops the imp's proxy and removes its config and its count
  readonly removeProxy: (imp: string) => Promise<void>;

  // stops each proxy that holds no call and went unused for the idle time, and keeps its count on
  // disk
  readonly removeIdle: () => Promise<void>;
  readonly removeAll: () => Promise<void>;
}

export interface SpendProxyDeps extends Pick<Clock, 'now'> {
  readonly log: (line: string) => void;
  readonly io: SpendProxyIO;

  // runs the reads of each proxy's output and exit, which end with the proxy
  readonly background: Pick<BackgroundWork, 'run'>;
}

type ProxyActor = Actor<typeof proxyMachine>;

export function createSpendProxies(settings: SpendSettings, deps: SpendProxyDeps): SpendProxies {
  deps.io.createDirectory(settings.directory);

  // one machine per imp for the life of the service, which owns its proxy's starts and stops
  const actors = new Map<string, ProxyActor>();

  const readActor = (imp: string): ProxyActor => {
    const existing = actors.get(imp);

    if (existing !== undefined) {
      return existing;
    }

    const actor = createActor(proxyMachine, {
      input: {
        imp,
        startProxy: () => startProxy(settings, deps, imp),
        background: deps.background,
      },
    });

    actor.start();
    actors.set(imp, actor);

    return actor;
  };

  const stopProxy = async (actor: ProxyActor): Promise<void> => {
    const stopped = Promise.withResolvers<undefined>();

    actor.send({
      type: 'stop',
      done: () => {
        stopped.resolve(undefined);
      },
    });

    await stopped.promise;
  };

  return {
    holdProxy: async (imp) => {
      const actor = readActor(imp);
      const waiter = Promise.withResolvers<RunningProxy>();

      actor.send({ type: 'hold', waiter, nowMs: deps.now() });

      const running = await waiter.promise;

      let released = false;

      return {
        origin: running.origin,
        release: () => {
          if (released) {
            return;
          }

          released = true;

          actor.send({ type: 'release', nowMs: deps.now() });
        },
      };
    },
    removeProxy: async (imp) => {
      await stopProxy(readActor(imp));

      const paths = buildProxyPaths(settings, imp);

      await Promise.all(
        [paths.config, paths.store, `${paths.store}.part`].map((path) => deps.io.removeFile(path)),
      );
    },
    removeIdle: async () => {
      const cutoffMs = deps.now() - settings.idleMs;

      await Promise.all(
        [...actors.values()].map(async (actor) => {
          const checked = Promise.withResolvers<undefined>();

          actor.send({
            type: 'idle',
            cutoffMs,
            done: () => {
              checked.resolve(undefined);
            },
          });

          await checked.promise;
        }),
      );
    },
    removeAll: async () => {
      await Promise.all([...actors.values()].map((actor) => stopProxy(actor)));
    },
  };
}

const startTimeoutMs = 10_000;

async function startProxy(
  settings: SpendSettings,
  deps: SpendProxyDeps,
  imp: string,
): Promise<RunningProxy> {
  const paths = buildProxyPaths(settings, imp);

  // the route's ID is the imp's name, so the path the broker sends on reaches the proxy unchanged
  const config = countingProxyConfigSchema.parse({
    listen: { hostname: '127.0.0.1', port: 0 },
    store: paths.store,
    limits: { dollars: settings.limitDollars },
    routes: {
      [imp]: { upstream: settings.upstream, model: settings.model, prices: settings.prices },
    },
  });

  await deps.io.writeFile(paths.config, JSON.stringify(config));

  const child = deps.io.runProxy([settings.proxyPath, '--config', paths.config]);
  const lines = readLines(child.stdout);
  const timeout = AbortSignal.timeout(startTimeoutMs);

  const port = await readStartedPort(lines, timeout, (line) => {
    deps.log(`${imp}: ${line}`);
  });

  if (port === null) {
    child.kill();

    await child.exited;

    throw new Error(`the counting proxy for ${imp} did not start`);
  }

  // the proxy writes each later line to the same pipe, which must keep draining
  deps.background.run(`read the output of the counting proxy of ${imp}`, () =>
    logLines(lines, imp, deps),
  );

  deps.background.run(`log the exit of the counting proxy of ${imp}`, () =>
    logExit(child, imp, deps),
  );

  return { process: child, origin: `http://127.0.0.1:${port}` };
}

function buildProxyPaths(
  settings: SpendSettings,
  imp: string,
): { readonly config: string; readonly store: string } {
  return {
    config: join(settings.directory, `${imp}.json`),
    store: join(settings.directory, `${imp}.count.json`),
  };
}

async function* readLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();

  let pending = '';

  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });

    const lines = pending.split('\n');

    pending = lines.pop() ?? '';
    yield* lines;
  }
}

// the proxy names its port in its start line, so each proxy takes a free one from the kernel
const startedLineSchema = z.looseObject({
  event: z.literal('proxy.started'),
  port: z.int().min(1).max(65_535),
});

// reads with next() rather than for await, because leaving a for await early closes the generator,
// and the log still needs its later lines
async function readStartedPort(
  lines: AsyncGenerator<string>,
  timeout: AbortSignal,
  logLine: (line: string) => void,
): Promise<number | null> {
  const timedOut = new Promise<null>((resolve) => {
    timeout.addEventListener('abort', () => {
      resolve(null);
    });
  });

  for (;;) {
    const next = await Promise.race([lines.next(), timedOut]);

    if (next === null || next.done === true) {
      return null;
    }

    logLine(next.value);

    const started = startedLineSchema.safeParse(parseJSONOrNull(next.value));

    if (started.success) {
      return started.data.port;
    }
  }
}

function parseJSONOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function logLines(
  lines: AsyncGenerator<string>,
  imp: string,
  deps: SpendProxyDeps,
): Promise<void> {
  for await (const line of lines) {
    deps.log(`${imp}: ${line}`);
  }
}

async function logExit(child: ProxyProcess, imp: string, deps: SpendProxyDeps): Promise<void> {
  const code = await child.exited;

  deps.log(`${imp}: the counting proxy exited ${String(code)}`);
}
