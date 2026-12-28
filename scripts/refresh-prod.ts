import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { maskDeploySecrets } from './mask-deploy-secrets.ts';
import { probeDirectory } from './probe-directory.ts';
import { retryTransientPulumi } from './retry-transient-pulumi.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';
import type { ScriptClock } from './system-clock.ts';
import { systemClock } from './system-clock.ts';

export interface RefreshProdOptions {
  readonly run: StreamedRunner;
  readonly clock: Pick<ScriptClock, 'sleep'>;
  readonly readText: (path: string) => Promise<string>;
  readonly probeDirectory: (path: string) => Promise<boolean>;

  // the checkout of the revision to apply
  readonly program: string;

  // GITHUB_ACTIONS, which the runner sets to true
  readonly githubActions: string;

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

  const infra = join(options.program, 'infra');

  // a spawn in a missing directory would report the program as not installed
  if (!(await options.probeDirectory(infra))) {
    options.printErr(`refresh-prod: no directory at ${infra}\n`);

    return 2;
  }

  const built = await options.run(['bun', 'run', 'provider:build'], {
    cwd: options.program,
    printOut: options.printOut,
    printErr: options.printErr,
  });

  if (built.exitCode !== 0) {
    return built.exitCode;
  }

  const env = await maskDeploySecrets({ ...options, envFile: join(options.program, '.env') });

  if (typeof env === 'number') {
    return env;
  }

  return retryTransientPulumi({
    ...options,
    env,
    args: [
      '-C',
      infra,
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
    readText: (path) => readFile(path, 'utf8'),
    probeDirectory,
    program: process.env['PROGRAM'] ?? '',
    githubActions: process.env['GITHUB_ACTIONS'] ?? '',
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
