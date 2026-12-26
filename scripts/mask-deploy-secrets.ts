import { z } from 'zod';
import { buildDeployMasks } from './build-deploy-masks.ts';
import { formatError } from './format-error.ts';
import type { RunResult } from './run-process.ts';

export interface MaskDeploySecretsOptions {
  // the env file of op:// references that the release's Pulumi commands read
  readonly envFile: string;

  // GITHUB_ACTIONS, which the runner sets to true
  readonly githubActions: string;
  readonly readText: (path: string) => Promise<string>;

  // a Runner or a StreamedRunner, called with no print functions
  readonly run: (argv: readonly string[]) => Promise<RunResult>;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// the whole environment that `op run --env-file` gives its child
export type DeployEnv = Readonly<Record<string, string>>;

// op 2.40.0's masking races and kills a run, so each release script resolves the env file here
// once, with that masking off, runs Pulumi in the environment this returns, and has the runner
// mask each value. A value leaves only inside an add-mask command, which the runner never prints.
export async function maskDeploySecrets(
  options: Readonly<MaskDeploySecretsOptions>,
): Promise<DeployEnv | number> {
  // outside a runner, nothing would consume the add-mask commands, and they would print the values
  if (options.githubActions !== 'true') {
    options.printErr(
      'mask-deploy-secrets: GITHUB_ACTIONS is not true, so no runner would hide the values\n',
    );

    return 2;
  }

  try {
    const envText = await options.readText(options.envFile);

    const names = getNames(envText);

    if (names instanceof Error) {
      options.printErr(`mask-deploy-secrets: ${names.message}\n`);

      return 1;
    }

    const resolved = await options.run([
      'op',
      'run',
      '--no-masking',
      `--env-file=${options.envFile}`,
      '--',
      'bun',
      '--print',
      'JSON.stringify(process.env)',
    ]);

    if (resolved.exitCode !== 0) {
      printOpErrors(options, resolved);

      return 1;
    }

    const env = parseDeployEnv(resolved.stdout.toString());

    if (env instanceof Error) {
      options.printErr(`mask-deploy-secrets: ${env.message}\n`);

      return 1;
    }

    const masks = buildDeployMasks(names, env);

    if (masks instanceof Error) {
      options.printErr(`mask-deploy-secrets: ${masks.message}\n`);

      return 1;
    }

    // Each stream gets every mask ahead of what a later command prints on it, because the runner
    // reads stdout and stderr apart and could read the other stream's lines first.
    options.printOut(masks.join(''));
    options.printErr(masks.join(''));

    options.printOut(
      `mask-deploy-secrets: masked ${masks.length} of the ${names.length} values in ${options.envFile}\n`,
    );

    return env;
  } catch (error) {
    options.printErr(`mask-deploy-secrets: ${formatError(error)}\n`);

    return 1;
  }
}

// the names that the NAME=value lines of an env file set, which op also reads with spaces around
// the `=`; any other line but a comment fails, so no value escapes the masks unseen
function getNames(text: string): string[] | Error {
  const names: string[] = [];

  for (const [index, line] of text.split('\n').entries()) {
    const name = /^\s*(?:export\s+)?(?<name>[A-Za-z_]\w*)\s*=/u.exec(line)?.groups?.['name'];

    if (name !== undefined) {
      names.push(name);
    } else if (line.trim() !== '' && !line.trim().startsWith('#')) {
      return new Error(`line ${index + 1} of the env file sets no NAME=value`);
    }
  }

  return names;
}

// Only op's own error lines pass, which name references and never values. bun writes no stderr
// for the print, so any other line would be something unexpected, and is left out.
function printOpErrors(options: Readonly<MaskDeploySecretsOptions>, resolved: RunResult): void {
  const errors = resolved.stderr
    .toString()
    .split('\n')
    .filter((line) => line.startsWith('[ERROR] '));

  options.printErr(errors.map((line) => `${line}\n`).join(''));
  options.printErr(`mask-deploy-secrets: op run failed (exit ${resolved.exitCode})\n`);
}

const deployEnvSchema = z.record(z.string(), z.string());

// The environment that op's child printed. The error names no part of the text, which holds the
// values before any mask.
function parseDeployEnv(text: string): DeployEnv | Error {
  const parsed = deployEnvSchema.safeParse(parseJSON(text));

  return parsed.success
    ? parsed.data
    : new Error("op run's child printed no environment of names and values");
}

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
