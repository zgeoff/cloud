import { ignoreRejection } from '@zgeoff/std';
import type { Clock } from '@zgeoff/std';

export interface SharedImpdTokenInput {
  readonly name: string;
  readonly scope: 'manage';
}

interface StartableImpd {
  readonly client: {
    readonly tokens: {
      readonly create: (input: SharedImpdTokenInput) => Promise<{ readonly secret: string }>;
    };
  };
  readonly stop: () => Promise<void>;
}

export interface StartSharedImpdDependencies<Impd extends StartableImpd> {
  readonly startImpd: () => Promise<Impd>;
  readonly clock: Clock;
  readonly limitMs: number;
  readonly logError: (message: string, error: unknown) => void;
}

export interface StartedSharedImpd<Impd> {
  readonly impd: Impd;
  readonly token: string;
}

export async function startSharedImpdWithinLimit<Impd extends StartableImpd>(
  dependencies: StartSharedImpdDependencies<Impd>,
): Promise<StartedSharedImpd<Impd>> {
  const impdStarting = dependencies.startImpd();

  const expiry = new AbortController();

  const deadline = Promise.withResolvers<never>();

  const cancelDeadline = dependencies.clock.schedule(() => {
    expiry.abort();

    deadline.reject(
      new Error(`the shared impd did not start within ${dependencies.limitMs / 1000} s`),
    );
  }, dependencies.limitMs);

  try {
    return await Promise.race([createSharedToken(impdStarting, expiry.signal), deadline.promise]);
  } catch (error) {
    // the file's afterAll finds no impd to stop, so a start that fails or ends late stops its own
    ignoreRejection(
      stopFailedImpd(impdStarting, dependencies.logError),
      'it logs a stop that fails, and the throw below reports the start that failed',
    );

    throw error;
  } finally {
    cancelDeadline();
  }
}

async function createSharedToken<Impd extends StartableImpd>(
  impdStarting: Promise<Impd>,
  expiry: AbortSignal,
): Promise<StartedSharedImpd<Impd>> {
  const impd = await impdStarting;

  expiry.throwIfAborted();

  const minted = await impd.client.tokens.create({ name: 'scripts-test', scope: 'manage' });

  return { impd, token: minted.secret };
}

async function stopFailedImpd(
  impdStarting: Promise<StartableImpd>,
  logError: (message: string, error: unknown) => void,
): Promise<void> {
  const [started] = await Promise.allSettled([impdStarting]);

  if (started.status === 'rejected') {
    return;
  }

  const [stopped] = await Promise.allSettled([started.value.stop()]);

  if (stopped.status === 'rejected') {
    logError('the shared impd did not stop after its start failed', stopped.reason);
  }
}
