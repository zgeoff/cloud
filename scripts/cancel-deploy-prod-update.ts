import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { holdProdLock } from './hold-prod-lock.ts';
import { maskDeploySecrets } from './mask-deploy-secrets.ts';
import { probeDirectory } from './probe-directory.ts';
import { probeFile } from './probe-file.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';
import type { ScriptClock } from './system-clock.ts';
import { systemClock } from './system-clock.ts';

export interface CancelDeployProdUpdateOptions {
  // runs kubectl and op, which inherit KUBECONFIG and OP_SERVICE_ACCOUNT_TOKEN
  readonly run: StreamedRunner;
  readonly clock: ScriptClock;
  readonly readText: (path: string) => Promise<string>;
  readonly probeDirectory: (path: string) => Promise<boolean>;
  readonly runID: string;
  readonly kubeconfig: string;

  // the checkout of the revision to apply
  readonly program: string;

  // GITHUB_ACTIONS, which the runner sets to true
  readonly githubActions: string;
  readonly refreshOutcome: string;
  readonly applyOutcome: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// Clears the lock that a cancelled refresh or apply left on the prod stack's Pulumi state. pulumi
// cancel ends whatever update holds that lock, so it runs only when the cancel stopped one of those
// two steps, and while the prod lock still names this run, even one whose lease ran out.
export async function cancelDeployProdUpdate(
  options: Readonly<CancelDeployProdUpdateOptions>,
): Promise<number> {
  const inputs = {
    RUN_ID: options.runID,
    KUBECONFIG: options.kubeconfig,
    PROGRAM: options.program,
  };

  const missing = Object.entries(inputs).find(([, value]) => value === '');

  if (missing !== undefined) {
    options.printErr(`cancel-deploy-prod-update: set ${missing[0]}\n`);

    return 2;
  }

  if (options.refreshOutcome !== 'cancelled' && options.applyOutcome !== 'cancelled') {
    options.printErr(
      'cancel-deploy-prod-update: the cancel stopped neither the refresh nor the apply, so no update of this run holds the Pulumi lock\n',
    );

    return 0;
  }

  if (!(await probeFile(options.kubeconfig))) {
    options.printErr(
      `cancel-deploy-prod-update: no kubeconfig at ${options.kubeconfig}, so the job never took the prod lock\n`,
    );

    return 0;
  }

  const status = await holdProdLock({
    args: ['check', `deploy-prod ${options.runID}`],
    run: options.run,
    clock: options.clock,
    waitDelay: '',
    printErr: options.printErr,
  });

  if (status === 3) {
    options.printErr(
      'cancel-deploy-prod-update: the job does not hold the prod lock, so it leaves the Pulumi lock to its holder\n',
    );
  }

  if (status !== 0) {
    return status;
  }

  const infra = join(options.program, 'infra');

  // a spawn in a missing directory would report the program as not installed
  if (!(await options.probeDirectory(infra))) {
    options.printErr(`cancel-deploy-prod-update: no directory at ${infra}\n`);

    return 2;
  }

  // one resolve of the env file, so a 1Password rate limit spends no request before the cancel's
  const env = await maskDeploySecrets({ ...options, envFile: join(options.program, '.env') });

  if (typeof env === 'number') {
    return env;
  }

  const cancelled = await options.run(['pulumi', 'cancel', '--stack', 'prod', '--yes'], {
    cwd: infra,
    env,
    printOut: options.printOut,
    printErr: options.printErr,
  });

  return cancelled.exitCode;
}

if (import.meta.main) {
  process.exitCode = await cancelDeployProdUpdate({
    run: runStreamedProcess,
    clock: systemClock,
    readText: (path) => readFile(path, 'utf8'),
    probeDirectory,
    runID: process.env['RUN_ID'] ?? '',
    kubeconfig: process.env['KUBECONFIG'] ?? '',
    program: process.env['PROGRAM'] ?? '',
    githubActions: process.env['GITHUB_ACTIONS'] ?? '',
    refreshOutcome: process.env['REFRESH_OUTCOME'] ?? '',
    applyOutcome: process.env['APPLY_OUTCOME'] ?? '',
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
