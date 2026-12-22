// drift-check.service runs it as root before and after run-host-drift-check.ts, because only root
// reads k3s's admin kubeconfig. It imports nothing outside Bun: it runs from a store tree without
// node_modules.

import { writeFile } from 'node:fs/promises';
import { formatError } from './format-error.ts';
import { holdProdLock } from './hold-prod-lock.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';
import type { ScriptClock } from './system-clock.ts';
import { systemClock } from './system-clock.ts';

export interface HoldHostProdLockOptions {
  readonly args: readonly string[];
  readonly run: StreamedRunner;
  readonly clock: ScriptClock;

  // systemd's INVOCATION_ID
  readonly invocationID: string;

  readonly lockStatusFile: string;

  // LOCK_WAIT_DELAY, in seconds, empty for the default
  readonly waitDelay: string;
  readonly printErr: (text: string) => void;
}

// A take that fails still exits 0, with its status in the lock status file, so the check runs and
// posts the failed alert, where systemd would fail the unit with no alert.
export async function holdHostProdLock(
  options: Readonly<HoldHostProdLockOptions>,
): Promise<number> {
  const [verb] = options.args;

  if (options.args.length !== 1 || (verb !== 'take' && verb !== 'release')) {
    options.printErr('usage: hold-host-prod-lock.ts take|release\n');

    return 2;
  }

  const inputs = { INVOCATION_ID: options.invocationID, LOCK_STATUS_FILE: options.lockStatusFile };
  const missing = Object.entries(inputs).find(([, value]) => value === '');

  if (missing !== undefined) {
    options.printErr(`hold-host-prod-lock: set ${missing[0]}\n`);

    return 2;
  }

  const holder = `drift-check ${options.invocationID}`;

  if (verb === 'release') {
    return holdProdLock({ ...options, args: ['release', holder] });
  }

  const status = await runTake(options, holder);

  await writeFile(options.lockStatusFile, `${status}\n`);

  return 0;
}

// It holds the lock for the check's 2700 s limit and room for the alert. The wait outlasts the 6000 s
// that a `release` job run holds it, so it ends when that run releases it or lets it run out.
async function runTake(
  options: Readonly<HoldHostProdLockOptions>,
  holder: string,
): Promise<number> {
  try {
    return await holdProdLock({ ...options, args: ['take', holder, '3000', '6300'] });
  } catch (error) {
    options.printErr(`hold-host-prod-lock: ${formatError(error)}\n`);

    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await holdHostProdLock({
    args: process.argv.slice(2),
    run: runStreamedProcess,
    clock: systemClock,
    invocationID: process.env['INVOCATION_ID'] ?? '',
    lockStatusFile: process.env['LOCK_STATUS_FILE'] ?? '',
    waitDelay: process.env['LOCK_WAIT_DELAY'] ?? '',
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
