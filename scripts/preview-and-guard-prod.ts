import { access, appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { retryTransientPulumi } from './retry-transient-pulumi.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';
import type { ScriptClock } from './system-clock.ts';
import { systemClock } from './system-clock.ts';

export interface PreviewAndGuardProdOptions {
  readonly run: StreamedRunner;
  readonly clock: Pick<ScriptClock, 'sleep'>;

  // the checkout of the revision to apply
  readonly program: string;

  readonly runnerTemp: string;

  // the runner's GITHUB_OUTPUT and GITHUB_STEP_SUMMARY files
  readonly githubOutput: string;
  readonly githubStepSummary: string;

  // RETRY_ATTEMPTS and RETRY_DELAY, each empty for its default
  readonly retryAttempts: string;
  readonly retryDelay: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// Previews the prod stack at the revision to apply, and runs this checkout's guard on the plan. The
// plan stays on the runner: the guard prints each held step's op and URN, never a resource's state.
// A failed preview still shows the guard's text.
export async function previewAndGuardProd(
  options: Readonly<PreviewAndGuardProdOptions>,
): Promise<number> {
  const inputs = {
    RUNNER_TEMP: options.runnerTemp,
    GITHUB_OUTPUT: options.githubOutput,
    GITHUB_STEP_SUMMARY: options.githubStepSummary,
    PROGRAM: options.program,
  };

  const missing = Object.entries(inputs).find(([, value]) => value === '');

  if (missing !== undefined) {
    options.printErr(`preview-and-guard-prod: set ${missing[0]}\n`);

    return 2;
  }

  // a missing directory fails here: a spawn in it would report the program as not installed
  await access(options.program);

  const built = await options.run(['bun', 'run', 'sdk:build'], {
    cwd: options.program,
    printOut: options.printOut,
    printErr: options.printErr,
  });

  if (built.exitCode !== 0) {
    return built.exitCode;
  }

  const plan = join(options.runnerTemp, 'plan.json');

  // --run-program refreshes through the providers that the program configures, as the apply does.
  // Without it, the refresh reads through the recorded providers, whose kubeconfig can name a server
  // that no longer answers.
  const preview = await retryTransientPulumi({
    ...options,
    args: [
      '-C',
      options.program,
      '--out',
      plan,
      'bun',
      'run',
      '--silent',
      'preview',
      '--',
      '--refresh',
      '--run-program',
      '--json',
    ],
  });

  const guard = await options.run(['bun', 'run', '--silent', 'ci:check-prod-plan', plan], {
    printErr: options.printErr,
  });

  await writeFile(join(options.runnerTemp, 'guard.txt'), guard.stdout);

  options.printOut(guard.stdout.toString());

  await appendFile(options.githubStepSummary, guard.stdout);

  if (preview !== 0) {
    options.printErr(`the preview failed (exit ${preview})\n`);

    return 1;
  }

  if (guard.exitCode !== 0 && guard.exitCode !== 3) {
    return 1;
  }

  const verdict = guard.exitCode === 0 ? 'apply' : 'hold';

  await appendFile(options.githubOutput, `verdict=${verdict}\n`);

  return 0;
}

if (import.meta.main) {
  process.exitCode = await previewAndGuardProd({
    run: runStreamedProcess,
    clock: systemClock,
    program: process.env['PROGRAM'] ?? '',
    runnerTemp: process.env['RUNNER_TEMP'] ?? '',
    githubOutput: process.env['GITHUB_OUTPUT'] ?? '',
    githubStepSummary: process.env['GITHUB_STEP_SUMMARY'] ?? '',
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
