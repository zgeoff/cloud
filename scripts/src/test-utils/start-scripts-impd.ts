import { afterAll, beforeAll, onTestFinished } from 'bun:test';
import type { startTestImpd as StartTestImpd, TestImpd } from '@impz/testing';
import { systemClock } from '@zgeoff/std';
import { z } from 'zod';
import { startSharedImpdWithinLimit } from './start-shared-impd-within-limit.ts';
import type { StartedSharedImpd } from './start-shared-impd-within-limit.ts';

export interface ScriptsImpd {
  readonly url: string;
  readonly token: string;
  readonly fail: TestImpd['fail'];

  // a client with the impd's root token, for state a test starts with: `calls` leaves its calls out
  readonly client: TestImpd['client'];

  // the stub stays for the file's later tests, because the impd has no way to remove one
  readonly stubImage: TestImpd['stubImage'];

  // every request the test sent the impd, with any token or none, in order. Read this to prove that
  // nothing was sent: the impd refuses a request with another token, and `calls` leaves it out
  readonly requests: TestImpd['requests'];

  // each procedure the test called with the right token, in order, as `<router>/<procedure>` or
  // `images/add <name> <ref>`
  readonly calls: readonly string[];

  readonly seedImage: TestImpd['seedImage'];
}

// the impd of this test file: the preload's beforeAll starts it and its afterAll stops it, so each
// file pays for one start outside its tests; each test's cleanup empties it
const shared: { impd: StartedSharedImpd<TestImpd> | undefined } = { impd: undefined };

// bun fails a hook after 5 s by default, and a 2-core machine took 6.4 s to start the impd and mint
// its token, so the start gets a limit of its own
const sharedImpdStartLimitMs = 60_000;

// bun's hook limit runs this long past the start's, so the start's own error, which names the impd,
// fails the file first
const hookGraceMs = 1000;

export function startSharedScriptsImpdPerFile(
  startTestImpd: typeof StartTestImpd,
  startLimitMs = sharedImpdStartLimitMs,
): void {
  beforeAll(async () => {
    shared.impd = await startSharedImpdWithinLimit({
      startImpd: startTestImpd,
      clock: systemClock,
      limitMs: startLimitMs,
      logError: (message, error) => {
        console.error(message, error);
      },
    });
  }, startLimitMs + hookGraceMs);

  afterAll(stopScriptsImpd);
}

export function startScriptsImpd(): ScriptsImpd {
  const sharedImpd = shared.impd;

  if (sharedImpd === undefined) {
    throw new Error('the preload has not started the impd');
  }

  const impd = sharedImpd.impd;
  const token = sharedImpd.token;
  const first = impd.calls.length;
  const firstRequest = impd.requests.length;
  let hasSeeded = false;

  onTestFinished(async () => {
    impd.clearFaults();

    // a test that adds no image skips the list, so a test that never drives images can't fail on it
    const hasAdded = impd.requests
      .slice(firstRequest)
      .some((request) => request.path === '/rpc/images/add');

    if (!hasSeeded && !hasAdded) {
      return;
    }

    for (const image of await impd.client.images.list()) {
      await impd.client.images.delete({ name: image.name });
    }
  });

  return {
    url: impd.url,
    token,
    fail: (...args) => impd.fail(...args),
    client: impd.client,
    stubImage: (ref, image) => {
      impd.stubImage(ref, image);
    },
    get requests() {
      return impd.requests.slice(firstRequest);
    },
    get calls() {
      return impd.calls
        .filter((call, index) => index >= first && call.authorization === `Bearer ${token}`)
        .map((call) => formatCall(call.procedure, call.input));
    },
    seedImage: (name) => {
      hasSeeded = true;

      return impd.seedImage(name);
    },
  };
}

// stops the impd of the file that has just ended; the preload starts another before the next file
async function stopScriptsImpd(): Promise<void> {
  const started = shared.impd;

  shared.impd = undefined;

  await started?.impd.stop();
}

const addInputSchema = z.object({ name: z.string(), ref: z.string() });

function formatCall(procedure: string, input: unknown): string {
  const add = addInputSchema.safeParse(input);

  return procedure === 'images/add' && add.success
    ? `${procedure} ${add.data.name} ${add.data.ref}`
    : procedure;
}
