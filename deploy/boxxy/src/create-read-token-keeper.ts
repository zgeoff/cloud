import { createPrivateKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { createBackgroundWork } from '@zgeoff/std';
import type { Clock } from '@zgeoff/std';
import { createInstallationToken } from './create-installation-token.ts';
import type { InstallConfig } from './types.ts';

// the current read token, which a plug-in reads at each call
export interface ReadTokenKeeper {
  readonly token: string;

  // cancels the next refresh, and waits for one in flight, which schedules none after it
  readonly stop: () => Promise<void>;
}

export type CreatedReadTokenKeeper =
  | { readonly kind: 'started'; readonly keeper: ReadTokenKeeper }
  | { readonly kind: 'refused'; readonly message: string };

export interface ReadTokenKeeperDependencies {
  readonly fetch: typeof globalThis.fetch;
  readonly clock: Pick<Clock, 'now' | 'schedule'>;
  readonly writeLog: (entry: Readonly<Record<string, string>>) => void;

  // saves each token the keeper mints, the first and each refresh, where git's credential helper
  // reads it
  readonly writeToken: (token: string) => Promise<void>;
}

// GitHub's installation tokens last an hour, so the keeper refreshes with a quarter of it left, and
// after a failed refresh tries again each minute
const refreshMarginMs = 15 * 60_000;
const retryDelayMs = 60_000;

// Mints the read App's first token, then keeps a current one, and saves each token for git. A
// failed first mint refuses, so the server never starts without a token. A failed refresh keeps the token it holds, which serves
// until it expires, logs the failure and tries again.
export async function createReadTokenKeeper(
  app: InstallConfig['readApp'],
  dependencies: ReadTokenKeeperDependencies,
): Promise<CreatedReadTokenKeeper> {
  const privateKey = findPrivateKey(app.privateKey);

  if (privateKey === undefined) {
    return {
      kind: 'refused',
      message: `the boxxy server can't sign with the private key of the GitHub App ${app.clientID} on installation ${app.installationID}; set BOXXY_READ_APP_PRIVATE_KEY to the App's RSA key in PEM`,
    };
  }

  const mint = () =>
    createInstallationToken({
      clientID: app.clientID,
      installationID: app.installationID,
      privateKey,
      fetch: dependencies.fetch,
      nowMs: dependencies.clock.now(),
    });

  const first = await mint();

  if (first.kind === 'refused') {
    return {
      kind: 'refused',
      message: `the boxxy server can't start without its read token: ${first.message}`,
    };
  }

  await dependencies.writeToken(first.token);

  let current = first;
  let stopped = false;
  let cancel = () => {};

  const background = createBackgroundWork({
    onError: (error, label) => {
      dependencies.writeLog({
        level: 'error',
        message: `boxxy server failed to ${label}`,
        reason: String(error),
      });
    },
  });

  const scheduleRefresh = (delayMs: number): void => {
    cancel = dependencies.clock.schedule(() => {
      background.run('refresh its read token', refresh);
    }, delayMs);
  };

  const refresh = async (): Promise<void> => {
    const minted = await mint();

    if (stopped) {
      return;
    }

    if (minted.kind === 'refused') {
      dependencies.writeLog({
        level: 'error',
        message: 'boxxy server kept its read token after a failed refresh',
        reason: minted.message,
        expiresAt: new Date(current.expiresAtMs).toISOString(),
      });

      scheduleRefresh(retryDelayMs);

      return;
    }

    current = minted;

    try {
      await dependencies.writeToken(minted.token);
    } catch (error) {
      dependencies.writeLog({
        level: 'error',
        message: "boxxy server couldn't save its refreshed read token for git",
        reason: String(error),
      });

      // git still reads the old token, which expires in 15 minutes, so save again soon
      scheduleRefresh(retryDelayMs);

      return;
    }

    scheduleRefresh(pickRefreshDelayMs(current.expiresAtMs, dependencies.clock.now()));
  };

  scheduleRefresh(pickRefreshDelayMs(current.expiresAtMs, dependencies.clock.now()));

  return {
    kind: 'started',
    keeper: {
      get token() {
        return current.token;
      },
      stop: async () => {
        stopped = true;

        cancel();

        const ended = await background.stop(5000);

        if (ended.unfinished.length > 0) {
          dependencies.writeLog({
            level: 'warn',
            message: 'boxxy server stopped with work unfinished',
            unfinished: ended.unfinished.join(', '),
          });
        }
      },
    },
  };
}

// undefined for text that holds no RSA private key, which RS256 needs: node's error would say
// nothing a reader can act on, and signing with another kind of key throws
function findPrivateKey(pem: string): KeyObject | undefined {
  try {
    const key = createPrivateKey(pem);

    return key.asymmetricKeyType === 'rsa' ? key : undefined;
  } catch {
    return undefined;
  }
}

function pickRefreshDelayMs(expiresAtMs: number, nowMs: number): number {
  return Math.max(0, expiresAtMs - refreshMarginMs - nowMs);
}
