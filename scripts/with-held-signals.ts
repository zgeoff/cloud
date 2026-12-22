// It imports nothing outside Bun: the nixos-checks job runs scripts without node_modules.

import { constants } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import { HeldSignalError } from './held-signal-error.ts';
import type { AttachedRunner } from './run-attached-process.ts';

const held = ['SIGINT', 'SIGQUIT', 'SIGTERM', 'SIGHUP'] as const;

type HeldSignal = (typeof held)[number];

// Holds this process's signals while the body runs, so the `finally` blocks of the body clean up.
// After a signal, the runner that the body gets throws once the running command has exited, and it
// starts no other. The process then ends by that signal.
export async function withHeldSignals(
  runAttached: AttachedRunner,
  body: (runAttached: AttachedRunner) => Promise<number>,
): Promise<number> {
  let received: HeldSignal | undefined;

  const listeners = held.map((signal) => {
    const onSignal = () => {
      received ??= signal;
    };

    process.on(signal, onSignal);

    return { signal, onSignal };
  });

  const requireNoSignal = () => {
    if (received !== undefined) {
      throw new HeldSignalError(128 + constants.signals[received]);
    }
  };

  try {
    return await body(async (argv, options) => {
      requireNoSignal();

      const result = await runAttached(argv, options);

      // a Ctrl-C that ended the command can reach this process's listener after the command's exit
      await setImmediate();

      requireNoSignal();

      return result;
    });
  } catch (error) {
    if (!(error instanceof HeldSignalError)) {
      throw error;
    }

    return error.exitCode;
  } finally {
    for (const listener of listeners) {
      process.off(listener.signal, listener.onSignal);
    }

    if (received !== undefined) {
      process.kill(process.pid, received);
    }
  }
}
