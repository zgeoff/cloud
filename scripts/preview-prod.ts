import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findJSONField } from './find-json-field.ts';
import { maskDeploySecrets } from './mask-deploy-secrets.ts';
import { probeDirectory } from './probe-directory.ts';
import { retryTransientPulumi } from './retry-transient-pulumi.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';
import type { ScriptClock } from './system-clock.ts';
import { systemClock } from './system-clock.ts';

export interface PreviewProdOptions {
  readonly run: StreamedRunner;
  readonly clock: Pick<ScriptClock, 'sleep'>;
  readonly readText: (path: string) => Promise<string>;
  readonly probeDirectory: (path: string) => Promise<boolean>;

  // the checkout of the revision to apply
  readonly program: string;

  readonly runnerTemp: string;

  // GITHUB_ACTIONS, which the runner sets to true
  readonly githubActions: string;

  // RETRY_ATTEMPTS and RETRY_DELAY, each empty for its default
  readonly retryAttempts: string;
  readonly retryDelay: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// A plan that Pulumi refuses, such as a delete of a protected namespace, fails here. The JSON plan
// holds each resource's state and the job's log is public, so it stays in a file on the runner, and
// only the messages of its error diagnostics print.
export async function previewProd(options: Readonly<PreviewProdOptions>): Promise<number> {
  const inputs = { RUNNER_TEMP: options.runnerTemp, PROGRAM: options.program };
  const missing = Object.entries(inputs).find(([, value]) => value === '');

  if (missing !== undefined) {
    options.printErr(`preview-prod: set ${missing[0]}\n`);

    return 2;
  }

  const infra = join(options.program, 'infra');

  // a spawn in a missing directory would report the program as not installed
  if (!(await options.probeDirectory(infra))) {
    options.printErr(`preview-prod: no directory at ${infra}\n`);

    return 2;
  }

  const built = await options.run(['bun', 'run', 'sdk:build'], {
    cwd: options.program,
    printOut: options.printOut,
    printErr: options.printErr,
  });

  if (built.exitCode !== 0) {
    return built.exitCode;
  }

  const provider = await options.run(['bun', 'run', 'provider:build'], {
    cwd: options.program,
    printOut: options.printOut,
    printErr: options.printErr,
  });

  if (provider.exitCode !== 0) {
    return provider.exitCode;
  }

  // the program's preview script, in the environment of its env file that maskDeploySecrets
  // resolves and masks
  const env = await maskDeploySecrets({ ...options, envFile: join(options.program, '.env') });

  if (typeof env === 'number') {
    return env;
  }

  const plan = join(options.runnerTemp, 'plan.json');

  const preview = await retryTransientPulumi({
    ...options,
    env,
    args: [
      '-C',
      infra,
      '--out',
      plan,
      'pulumi',
      'preview',
      '--stack',
      'prod',
      '--refresh',
      '--json',
    ],
  });

  const digest = await loadDigest(options, plan);

  const errors = collectErrorMessages(digest);

  options.printErr(errors.map((message) => `preview error: ${message}\n`).join(''));

  if (preview !== 0) {
    options.printErr(`the preview failed (exit ${preview})\n`);

    return preview;
  }

  if (errors.length > 0) {
    return 1;
  }

  if (digest === undefined) {
    options.printErr('preview-prod: the preview printed no JSON plan\n');

    return 1;
  }

  return 0;
}

// undefined when the file holds no JSON, as after a preview that failed before it planned
async function loadDigest(options: Readonly<PreviewProdOptions>, path: string): Promise<unknown> {
  try {
    const text = await options.readText(path);

    const digest: unknown = JSON.parse(text);

    return digest;
  } catch {
    return undefined;
  }
}

function collectErrorMessages(digest: unknown): string[] {
  const diagnostics = findJSONField(digest, 'diagnostics');

  if (!Array.isArray(diagnostics)) {
    return [];
  }

  return diagnostics
    .filter((diagnostic: unknown) => findJSONField(diagnostic, 'severity') === 'error')
    .map((diagnostic: unknown) => String(findJSONField(diagnostic, 'message')).trim());
}

if (import.meta.main) {
  process.exitCode = await previewProd({
    run: runStreamedProcess,
    clock: systemClock,
    readText: (path) => readFile(path, 'utf8'),
    probeDirectory,
    program: process.env['PROGRAM'] ?? '',
    runnerTemp: process.env['RUNNER_TEMP'] ?? '',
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
