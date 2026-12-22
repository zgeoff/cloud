import { rename, rm, writeFile } from 'node:fs/promises';
import { holdProdLock } from './hold-prod-lock.ts';
import { probeFile } from './probe-file.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';
import type { ScriptClock } from './system-clock.ts';
import { systemClock } from './system-clock.ts';

export interface HoldDeployProdLockOptions {
  readonly args: readonly string[];

  // runs op and kubectl, which inherit OP_SERVICE_ACCOUNT_TOKEN and KUBECONFIG
  readonly run: StreamedRunner;
  readonly clock: ScriptClock;
  readonly runID: string;

  // the KUBECONFIG file that take writes and release removes
  readonly kubeconfig: string;

  // LOCK_WAIT_DELAY, in seconds, empty for the default
  readonly waitDelay: string;
  readonly printErr: (text: string) => void;
}

// The `release` job's hold, before its first Pulumi step and after its last. The holder names no
// attempt, so a re-run of a run whose runner died holding the lock takes that hold back.
export async function holdDeployProdLock(
  options: Readonly<HoldDeployProdLockOptions>,
): Promise<number> {
  const [verb] = options.args;

  if (options.args.length !== 1 || (verb !== 'take' && verb !== 'release')) {
    options.printErr('usage: hold-deploy-prod-lock.ts take|release\n');

    return 2;
  }

  const inputs = { RUN_ID: options.runID, KUBECONFIG: options.kubeconfig };
  const missing = Object.entries(inputs).find(([, value]) => value === '');

  if (missing !== undefined) {
    options.printErr(`hold-deploy-prod-lock: set ${missing[0]}\n`);

    return 2;
  }

  const holder = `deploy-prod ${options.runID}`;
  const runVerb = verb === 'release' ? runRelease : runTake;

  const exitCode = await runVerb(options, holder);

  return exitCode;
}

async function runRelease(
  options: Readonly<HoldDeployProdLockOptions>,
  holder: string,
): Promise<number> {
  if (!(await probeFile(options.kubeconfig))) {
    options.printErr(
      `hold-deploy-prod-lock: no kubeconfig at ${options.kubeconfig}, so the job never took the lock\n`,
    );

    return 0;
  }

  try {
    return await holdProdLock({ ...options, args: ['release', holder] });
  } finally {
    await rm(options.kubeconfig, { force: true });
  }
}

// It holds the lock for the job's 100-minute limit. The wait outlasts the 3000 s that the scheduled
// drift check holds it, so it ends when the check releases it or lets it run out.
async function runTake(
  options: Readonly<HoldDeployProdLockOptions>,
  holder: string,
): Promise<number> {
  const read = await options.run(
    ['op', 'read', '--no-newline', 'op://cloud-deploy/k3s-kubeconfig/kubeconfig.yaml'],
    { printErr: options.printErr },
  );

  if (read.exitCode !== 0) {
    return read.exitCode;
  }

  const written = `${options.kubeconfig}.${crypto.randomUUID()}`;

  try {
    await writeFile(written, read.stdout, { mode: 0o600, flag: 'wx' });
    await rename(written, options.kubeconfig);
  } finally {
    await rm(written, { force: true });
  }

  return holdProdLock({ ...options, args: ['take', holder, '6000', '3300'] });
}

if (import.meta.main) {
  process.exitCode = await holdDeployProdLock({
    args: process.argv.slice(2),
    run: runStreamedProcess,
    clock: systemClock,
    runID: process.env['RUN_ID'] ?? '',
    kubeconfig: process.env['KUBECONFIG'] ?? '',
    waitDelay: process.env['LOCK_WAIT_DELAY'] ?? '',
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
