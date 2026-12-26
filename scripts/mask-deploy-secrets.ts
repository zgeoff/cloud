import { readFile } from 'node:fs/promises';
import { formatError } from './format-error.ts';
import type { RunResult } from './run-process.ts';

export interface MaskDeploySecretsOptions {
  // the env file of op:// references that the next `op run --no-masking` resolves
  readonly envFile: string;

  // GITHUB_ACTIONS, which the runner sets to true
  readonly githubActions: string;

  // a Runner or a StreamedRunner, called with no print functions
  readonly run: (argv: readonly string[]) => Promise<RunResult>;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// A value under 4 characters is left unmasked: no credential is that short, and the runner would
// hide every copy of it in the log, such as each `-` for a tailnet named `-`.
const minimumMaskLength = 4;

// op 2.40.0's masking races with itself and kills a run, so the release job's scripts run `op run
// --no-masking` and call this first, so the runner masks each value in op's place. A value leaves
// this process only inside an add-mask command, which the runner consumes and never prints.
export async function maskDeploySecrets(
  options: Readonly<MaskDeploySecretsOptions>,
): Promise<number> {
  // outside a runner, nothing would consume the add-mask commands, and they would print the values
  if (options.githubActions !== 'true') {
    options.printErr(
      'mask-deploy-secrets: GITHUB_ACTIONS is not true, so no runner would hide the values; run op run without --no-masking instead\n',
    );

    return 2;
  }

  try {
    const envText = await readFile(options.envFile, 'utf8');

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
      'env',
      '-0',
    ]);

    if (resolved.exitCode !== 0) {
      printOpErrors(options, resolved);

      return 1;
    }

    const values = pickValues(resolved.stdout.toString(), names);
    const missing = names.filter((name) => !values.has(name));

    if (missing.length > 0) {
      options.printErr(`mask-deploy-secrets: op run set no ${missing.join(', ')}\n`);

      return 1;
    }

    const masked = [...values.values()].filter((value) => value.trim().length >= minimumMaskLength);

    options.printOut(masked.map((value) => `::add-mask::${escapeCommandData(value)}\n`).join(''));

    options.printOut(
      `mask-deploy-secrets: masked ${masked.length} of the ${names.length} values in ${options.envFile}\n`,
    );

    return 0;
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

// Only op's own error lines pass, which name references and never values. `env -0` writes no
// stderr, so any other line would be something unexpected, and is left out.
function printOpErrors(options: Readonly<MaskDeploySecretsOptions>, resolved: RunResult): void {
  const errors = resolved.stderr
    .toString()
    .split('\n')
    .filter((line) => line.startsWith('[ERROR] '));

  options.printErr(errors.map((line) => `${line}\n`).join(''));
  options.printErr(`mask-deploy-secrets: op run failed (exit ${resolved.exitCode})\n`);
}

// the named values in the NUL-separated output of `env -0`
function pickValues(output: string, names: readonly string[]): Map<string, string> {
  const wanted = new Set(names);
  const values = new Map<string, string>();

  for (const entry of output.split('\0')) {
    const equals = entry.indexOf('=');
    const name = entry.slice(0, equals);

    if (equals > 0 && wanted.has(name)) {
      values.set(name, entry.slice(equals + 1));
    }
  }

  return values;
}

// The escapes of a workflow command's data, which the runner undoes. The runner masks the whole
// value, each of its lines, and their JSON, base64 and URL encodings.
function escapeCommandData(value: string): string {
  return value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}
