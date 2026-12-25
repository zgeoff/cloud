import { createBackgroundWork, systemClock } from '@zgeoff/std';
import { buildGitHubClient } from './build-github-client.ts';
import { buildImpdClient } from './build-impd-client.ts';
import { buildSpendProxyIO } from './build-spend-proxy-io.ts';
import { createPreviewStore } from './create-preview-store.ts';
import type { SpendProxies } from './create-spend-proxies.ts';
import { createSpendProxies } from './create-spend-proxies.ts';
import type { PreviewConfig } from './load-preview-config.ts';
import { makeLinkHandler } from './make-link-handler.ts';
import { makeSlotLock } from './make-slot-lock.ts';
import { makeSpendHandler } from './make-spend-handler.ts';
import { makeWebhookHandler } from './make-webhook-handler.ts';
import { runEgressUpdate } from './run-egress-update.ts';
import { runIdleSweep } from './run-idle-sweep.ts';
import type { PreviewDeps } from './types.ts';

interface PreviewService {
  readonly linkPort: number | null;
  readonly findSpendPort: () => number | null;
  readonly stop: () => Promise<void>;
}

export function startPreviewService(config: PreviewConfig): PreviewService {
  const store = createPreviewStore(config.databasePath);

  const background = createBackgroundWork({
    onError: (error, label) => {
      writeLog(`previews: ${label} failed: ${String(error)}`);
    },
  });

  // a boot runs only inside the process that started it, so none survives a restart
  const interrupted = store.updateInterruptedBoots();

  const spendProxies =
    config.spend === null
      ? null
      : createSpendProxies(config.spend.settings, {
          now: systemClock.now,
          log: writeLog,
          io: buildSpendProxyIO(),
          background,
        });

  const deps: PreviewDeps = {
    settings: config.settings,
    spendProxies,
    store,
    impd: buildImpdClient(config.impdURL, config.impdToken),
    github: buildGitHubClient('https://api.github.com', config.githubApp, systemClock.now),
    webhookSecret: config.webhookSecret,
    pendingBoots: new Set(),
    withSlotLock: makeSlotLock(),
    now: systemClock.now,
    sleep: systemClock.sleep,
    log: writeLog,
  };

  const egressStop = new AbortController();

  const spendListener: { port: number | null } = { port: null };

  const spendServer = startSpendServer(config.spend, spendProxies, deps, {
    signal: egressStop.signal,
    onOpen: (port) => {
      spendListener.port = port;
    },
  });

  // two listeners, so the public route reaches the webhook alone: the link listener on the tailnet,
  // and the webhook listener that the cluster's tunnel dials
  const linkServer = Bun.serve({
    ...config.linkListener,
    fetch: makeLinkHandler({ ...deps, background }),
  });

  const webhookServer = Bun.serve({ ...config.webhookListener, fetch: makeWebhookHandler(deps) });

  const sweep = setInterval(() => {
    background.run('sleep the idle imps', () => runIdleSweep(deps));
    background.run('stop the idle counting proxies', () => spendProxies?.removeIdle());
  }, config.sweepIntervalMs);

  deps.log(`previews: the last stop failed ${interrupted} boots`);

  deps.log(
    `previews: links on ${config.linkListener.hostname}:${linkServer.port}, webhook on ${config.webhookListener.hostname}:${webhookServer.port}`,
  );

  return {
    linkPort: linkServer.port ?? null,
    findSpendPort: () => spendListener.port,
    stop: async () => {
      clearInterval(sweep);

      egressStop.abort();

      const spend = await spendServer;

      await Promise.all([linkServer.stop(), webhookServer.stop(), spend?.stop()]);
      await Promise.allSettled(deps.pendingBoots);
      await spendProxies?.removeAll();

      const stopped = await background.stop(5000);

      try {
        if (stopped.unfinished.length > 0) {
          writeLog(`previews: stopped with work unfinished: ${stopped.unfinished.join(', ')}`);
        }
      } finally {
        store.close();
      }
    },
  };
}

function writeLog(line: string): void {
  console.log(line);
}

interface SpendServerEvents {
  readonly signal: AbortSignal;
  readonly onOpen: (port: number | null) => void;
}

// The third listener, on the docker bridge, which imp-host's broker dials with each preview's model
// calls. A guest outside the public policy reaches it as the broker does, so it opens only once
// every imp has that policy. A streamed reply can sit quiet for longer than Bun's idle timeout.
async function startSpendServer(
  spend: PreviewConfig['spend'],
  proxies: SpendProxies | null,
  deps: PreviewDeps,
  events: SpendServerEvents,
): Promise<Bun.Server<undefined> | null> {
  const isUpdated = await runEgressUpdate(deps, events.signal);

  if (!isUpdated || spend === null || proxies === null) {
    return null;
  }

  const server = Bun.serve({
    ...spend.listener,
    idleTimeout: 0,
    fetch: makeSpendHandler({ store: deps.store, proxies, sendRequest: fetch, log: writeLog }),
  });

  events.onOpen(server.port ?? null);

  writeLog(
    `previews: model routes on ${spend.listener.hostname}:${server.port}, $${spend.settings.limitDollars} each`,
  );

  return server;
}
