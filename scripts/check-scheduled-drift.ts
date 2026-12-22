// It imports nothing outside Bun: the host's drift check runs it from a store tree without
// node_modules.

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { retryTransientPulumi } from './retry-transient-pulumi.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';
import type { ScriptClock } from './system-clock.ts';
import { systemClock } from './system-clock.ts';

export interface CheckScheduledDriftOptions {
  // more arguments for pulumi
  readonly args: readonly string[];

  // runs pulumi, which inherits the credentials
  readonly run: StreamedRunner;
  readonly clock: Pick<ScriptClock, 'sleep'>;

  // the tree that holds infra/
  readonly root: string;

  readonly outcomeFile: string;

  // RETRY_ATTEMPTS and RETRY_DELAY, each empty for its default
  readonly retryAttempts: string;
  readonly retryDelay: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// Without the program, Pulumi configures each provider from the state. The excluded providers would
// take the full-account Onidel key and the admin kubeconfig that the state holds.
export async function checkScheduledDrift(
  options: Readonly<CheckScheduledDriftOptions>,
): Promise<number> {
  if (options.outcomeFile === '') {
    options.printErr('check-scheduled-drift: set OUTCOME_FILE\n');

    return 2;
  }

  const status = await retryTransientPulumi({
    ...options,
    args: [
      '-C',
      join(options.root, 'infra'),
      'pulumi',
      'refresh',
      '--stack',
      'prod',
      '--preview-only',
      '--expect-no-changes',
      '--non-interactive',
      '--exclude',
      'urn:pulumi:prod::geoff-cloud::**onidel:index:**',
      '--exclude',
      'urn:pulumi:prod::geoff-cloud::**kubernetes:**',
      ...options.args,
    ],
  });

  await writeFile(options.outcomeFile, `${pickOutcome(status)}\n`);

  return status;
}

// 7 is ExitNoChanges in Pulumi's stable exit-code contract: --expect-no-changes found a change
function pickOutcome(status: number): 'clean' | 'drift' | 'failed' {
  if (status === 0) {
    return 'clean';
  }

  return status === 7 ? 'drift' : 'failed';
}

if (import.meta.main) {
  process.exitCode = await checkScheduledDrift({
    args: process.argv.slice(2),
    run: runStreamedProcess,
    clock: systemClock,
    root: join(import.meta.dir, '..'),
    outcomeFile: process.env['OUTCOME_FILE'] ?? '',
    retryAttempts: process.env['RETRY_ATTEMPTS'] ?? '',
    retryDelay: process.env['RETRY_DELAY'] ?? '',
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
