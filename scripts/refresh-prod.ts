import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { retryTransientPulumi } from './retry-transient-pulumi.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';
import type { ScriptClock } from './system-clock.ts';
import { systemClock } from './system-clock.ts';

export interface RefreshProdOptions {
  readonly run: StreamedRunner;
  readonly clock: Pick<ScriptClock, 'sleep'>;

  // the checkout of the revision to apply
  readonly program: string;

  // RETRY_ATTEMPTS and RETRY_DELAY, each empty for its default
  readonly retryAttempts: string;
  readonly retryDelay: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// A refresh writes only what it reads into the state and changes no resource, so a second try is
// safe. It names the pulumi command itself, not a package script of the program, so it also
// refreshes a revision older than this script.
export async function refreshProd(options: Readonly<RefreshProdOptions>): Promise<number> {
  if (options.program === '') {
    options.printErr('refresh-prod: set PROGRAM\n');

    return 2;
  }

  // a missing directory fails here: a spawn in it would report the program as not installed
  await access(options.program);

  const built = await options.run(['bun', 'run', 'provider:build'], {
    cwd: options.program,
    printOut: options.printOut,
    printErr: options.printErr,
  });

  if (built.exitCode !== 0) {
    return built.exitCode;
  }

  return retryTransientPulumi({
    ...options,
    args: [
      '-C',
      join(options.program, 'infra'),
      'op',
      'run',
      '--env-file=../.env',
      '--',
      'pulumi',
      'refresh',
      '--stack',
      'prod',
      '--yes',

      // through the program's providers, as the apply: a recorded kubeconfig can name a dead server
      '--run-program',
      '--skip-preview',
      '--suppress-outputs',
    ],
  });
}

if (import.meta.main) {
  process.exitCode = await refreshProd({
    run: runStreamedProcess,
    clock: systemClock,
    program: process.env['PROGRAM'] ?? '',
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
