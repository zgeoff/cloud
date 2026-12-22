// Takes, releases and checks the prod lock, the Lease that the scheduled drift check and the
// `release` job both hold while they use the prod stack's state. It imports nothing outside Bun:
// the host's drift check runs it from a store tree without node_modules.

import { ExitError } from './exit-error.ts';
import { findJSONField } from './find-json-field.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';
import type { ScriptClock } from './system-clock.ts';
import { systemClock } from './system-clock.ts';
import { withExitCode } from './with-exit-code.ts';

export interface HoldProdLockOptions {
  readonly args: readonly string[];

  // runs kubectl, which reads the cluster from KUBECONFIG
  readonly run: StreamedRunner;
  readonly clock: ScriptClock;

  // LOCK_WAIT_DELAY, in seconds, empty for the default
  readonly waitDelay: string;
  readonly printErr: (text: string) => void;
}

const namespace = 'kube-system';
const name = 'cloud-prod-state';

export async function holdProdLock(options: Readonly<HoldProdLockOptions>): Promise<number> {
  const [verb = '', holder = '', leaseSeconds = '', waitSeconds = ''] = options.args;
  const count = options.args.length;
  const hasLimits = /^[1-9]\d*$/u.test(leaseSeconds) && /^\d+$/u.test(waitSeconds);

  if (holder !== '' && verb === 'take' && count === 4 && hasLimits) {
    const limits = { leaseSeconds: Number(leaseSeconds), waitSeconds: Number(waitSeconds) };

    const exitCode = await withExitCode(options.printErr, () => runTake(options, holder, limits));

    return exitCode;
  }

  if (holder !== '' && verb === 'release' && count === 2) {
    const exitCode = await withExitCode(options.printErr, () => runRelease(options, holder));

    return exitCode;
  }

  if (holder !== '' && verb === 'check' && count === 2) {
    const exitCode = await withExitCode(options.printErr, () => runCheck(options, holder));

    return exitCode;
  }

  options.printErr(
    'usage: hold-prod-lock.ts take <holder> <lease seconds> <wait seconds> | release <holder> | check <holder>\n',
  );

  return 2;
}

interface TakeLimits {
  readonly leaseSeconds: number;
  readonly waitSeconds: number;
}

// Each replace carries the resourceVersion it read, so of two takers at once only one wins, and the
// other reads again.
async function runTake(
  options: Readonly<HoldProdLockOptions>,
  holder: string,
  limits: Readonly<TakeLimits>,
): Promise<number> {
  const delay = options.waitDelay || '30';
  const startSeconds = toSeconds(options.clock.now());

  for (;;) {
    const nowSeconds = toSeconds(options.clock.now());
    const now = toLeaseTime(nowSeconds);

    const spec = {
      holderIdentity: holder,
      leaseDurationSeconds: limits.leaseSeconds,
      acquireTime: now,
      renewTime: now,
    };

    const current = await readLease(options);

    const currentHolder = getHolder(current);

    if (currentHolder === '' || currentHolder === holder) {
      const written = await writeLease(options, current, spec);

      if (written) {
        break;
      }

      continue;
    }

    const expiresSeconds = getExpirySeconds(current);

    if (nowSeconds >= expiresSeconds) {
      options.printErr(
        `hold-prod-lock: ${currentHolder} let the prod lock run out at ${toLeaseTime(expiresSeconds)}; taking it over\n`,
      );

      const written = await writeLease(options, current, spec);

      if (written) {
        break;
      }

      continue;
    }

    if (nowSeconds - startSeconds >= limits.waitSeconds) {
      throw new ExitError(
        75,
        `hold-prod-lock: ${currentHolder} still holds the prod lock after ${limits.waitSeconds}s`,
      );
    }

    options.printErr(
      `hold-prod-lock: ${currentHolder} holds the prod lock until ${toLeaseTime(expiresSeconds)}; asking again in ${delay}s\n`,
    );

    await options.clock.sleep(parseDelayMs(delay));
  }

  options.printErr(`hold-prod-lock: took the prod lock as ${holder}\n`);

  return 0;
}

function toSeconds(timeMs: number): number {
  return Math.floor(timeMs / 1000);
}

function toLeaseTime(seconds: number): string {
  return new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/u, '.000000Z');
}

// undefined when there is no Lease
async function readLease(options: Readonly<HoldProdLockOptions>): Promise<unknown> {
  const result = await options.run([
    'kubectl',
    '--request-timeout=30s',
    '--namespace',
    namespace,
    'get',
    'lease',
    name,
    '--output',
    'json',
  ]);

  if (result.exitCode !== 0) {
    const error = result.stderr.toString();

    if (/^Error from server \(NotFound\)/mu.test(error)) {
      return undefined;
    }

    throw new ExitError(1, error.trimEnd());
  }

  const text = result.stdout.toString().trim();

  if (text === '') {
    return undefined;
  }

  try {
    const lease: unknown = JSON.parse(text);

    return lease;
  } catch {
    throw new ExitError(1, 'hold-prod-lock: kubectl printed a lease that is not JSON');
  }
}

// empty when no one holds the lock
function getHolder(lease: unknown): string {
  const holder = findJSONField(findJSONField(lease, 'spec'), 'holderIdentity');

  return typeof holder === 'string' ? holder : '';
}

// Creates the Lease, or replaces the one read, whose metadata carries the resourceVersion that the
// API compares. Returns false when another writer won the race.
async function writeLease(
  options: Readonly<HoldProdLockOptions>,
  current: unknown,
  spec: Readonly<Record<string, unknown>>,
): Promise<boolean> {
  const lease =
    current === undefined
      ? {
          apiVersion: 'coordination.k8s.io/v1',
          kind: 'Lease',
          metadata: { namespace, name },
          spec,
        }
      : {
          apiVersion: findJSONField(current, 'apiVersion'),
          kind: findJSONField(current, 'kind'),
          metadata: findJSONField(current, 'metadata'),
          spec,
        };

  const verb = current === undefined ? 'create' : 'replace';

  const result = await options.run(['kubectl', '--request-timeout=30s', verb, '--filename', '-'], {
    stdin: Buffer.from(`${JSON.stringify(lease)}\n`),
  });

  if (result.exitCode === 0) {
    return true;
  }

  const error = result.stderr.toString();

  if (/^Error from server \((?:AlreadyExists|Conflict|NotFound)\)/mu.test(error)) {
    return false;
  }

  throw new ExitError(1, error.trimEnd());
}

function getExpirySeconds(lease: unknown): number {
  const spec = findJSONField(lease, 'spec');
  const renewTime = findJSONField(spec, 'renewTime');
  const duration = findJSONField(spec, 'leaseDurationSeconds');
  const renewedMs = typeof renewTime === 'string' ? Date.parse(renewTime) : Number.NaN;

  if (typeof duration !== 'number') {
    throw new ExitError(
      1,
      `hold-prod-lock: the lease of ${getHolder(lease)} does not say when it runs out`,
    );
  }

  // a lease with no renewal time that reads counts as run out, so it never holds the lock for good
  return (Number.isNaN(renewedMs) ? 0 : toSeconds(renewedMs)) + duration;
}

function parseDelayMs(delay: string): number {
  if (!/^\d+(?:\.\d+)?$/u.test(delay)) {
    throw new ExitError(1, `hold-prod-lock: LOCK_WAIT_DELAY is no number of seconds: ${delay}`);
  }

  return Number(delay) * 1000;
}

async function runRelease(options: Readonly<HoldProdLockOptions>, holder: string): Promise<number> {
  for (;;) {
    const current = await readLease(options);

    if (getHolder(current) !== holder) {
      options.printErr(`hold-prod-lock: ${holder} does not hold the prod lock; leaving it\n`);

      return 0;
    }

    const { holderIdentity: _, ...spec } = Object.fromEntries(
      Object.entries(findJSONField(current, 'spec') ?? {}),
    );

    const written = await writeLease(options, current, spec);

    if (written) {
      break;
    }
  }

  options.printErr(`hold-prod-lock: released the prod lock as ${holder}\n`);

  return 0;
}

// Exits 3 when another holder has the lock. A lease that ran out still counts, because a taker always
// replaces the holder, so no one else took the lock while the Lease names this one.
async function runCheck(options: Readonly<HoldProdLockOptions>, holder: string): Promise<number> {
  const current = await readLease(options);

  const currentHolder = getHolder(current);

  if (currentHolder !== holder) {
    options.printErr(
      `hold-prod-lock: ${holder} does not hold the prod lock; its holder is ${currentHolder || 'no one'}\n`,
    );

    return 3;
  }

  const expiresSeconds = getExpirySeconds(current);
  const expires = toLeaseTime(expiresSeconds);

  if (toSeconds(options.clock.now()) >= expiresSeconds) {
    options.printErr(
      `hold-prod-lock: ${holder} holds the prod lock; its lease ran out at ${expires}, and no one took it over\n`,
    );

    return 0;
  }

  options.printErr(`hold-prod-lock: ${holder} holds the prod lock until ${expires}\n`);

  return 0;
}

if (import.meta.main) {
  process.exitCode = await holdProdLock({
    args: process.argv.slice(2),
    run: runStreamedProcess,
    clock: systemClock,
    waitDelay: process.env['LOCK_WAIT_DELAY'] ?? '',
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
