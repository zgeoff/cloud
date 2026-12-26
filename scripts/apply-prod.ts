import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { maskDeploySecrets } from './mask-deploy-secrets.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';

export interface ApplyProdOptions {
  readonly run: StreamedRunner;

  // the checkout of the revision to apply
  readonly program: string;

  // GITHUB_ACTIONS, which the runner sets to true
  readonly githubActions: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// The program's up script, with op's masking off, after the runner learns to mask each value. It
// runs once: a second apply is not the same as the first, so no failure of it is tried again.
export async function applyProd(options: Readonly<ApplyProdOptions>): Promise<number> {
  if (options.program === '') {
    options.printErr('apply-prod: set PROGRAM\n');

    return 2;
  }

  const infra = join(options.program, 'infra');

  // a missing directory fails here: a spawn in it would report the program as not installed
  await access(infra);

  const built = await options.run(['bun', 'run', 'provider:build'], {
    cwd: options.program,
    printOut: options.printOut,
    printErr: options.printErr,
  });

  if (built.exitCode !== 0) {
    return built.exitCode;
  }

  const masked = await maskDeploySecrets({ ...options, envFile: join(options.program, '.env') });

  if (masked !== 0) {
    return masked;
  }

  const applied = await options.run(
    [
      'op',
      'run',
      '--no-masking',
      '--env-file=../.env',
      '--',
      'pulumi',
      'up',
      '--stack',
      'prod',
      '--yes',
      '--skip-preview',
      '--suppress-outputs',
    ],
    { cwd: infra, printOut: options.printOut, printErr: options.printErr },
  );

  return applied.exitCode;
}

if (import.meta.main) {
  process.exitCode = await applyProd({
    run: runStreamedProcess,
    program: process.env['PROGRAM'] ?? '',
    githubActions: process.env['GITHUB_ACTIONS'] ?? '',
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
