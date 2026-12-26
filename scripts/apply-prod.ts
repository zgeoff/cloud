import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { maskDeploySecrets } from './mask-deploy-secrets.ts';
import { probeDirectory } from './probe-directory.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';

export interface ApplyProdOptions {
  readonly run: StreamedRunner;
  readonly readText: (path: string) => Promise<string>;
  readonly probeDirectory: (path: string) => Promise<boolean>;

  // the checkout of the revision to apply
  readonly program: string;

  // GITHUB_ACTIONS, which the runner sets to true
  readonly githubActions: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// The program's up, in the environment of its env file that maskDeploySecrets resolves and masks.
// It runs once: a second apply is not the same as the first, so no failure of it is tried again.
export async function applyProd(options: Readonly<ApplyProdOptions>): Promise<number> {
  if (options.program === '') {
    options.printErr('apply-prod: set PROGRAM\n');

    return 2;
  }

  const infra = join(options.program, 'infra');

  // a spawn in a missing directory would report the program as not installed
  if (!(await options.probeDirectory(infra))) {
    options.printErr(`apply-prod: no directory at ${infra}\n`);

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

  const applied = await options.run(
    ['pulumi', 'up', '--stack', 'prod', '--yes', '--skip-preview', '--suppress-outputs'],
    { cwd: infra, env, printOut: options.printOut, printErr: options.printErr },
  );

  return applied.exitCode;
}

if (import.meta.main) {
  process.exitCode = await applyProd({
    run: runStreamedProcess,
    readText: (path) => readFile(path, 'utf8'),
    probeDirectory,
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
