import { ExitError } from './exit-error.ts';
import type { AttachedRunOptions, AttachedRunner } from './run-attached-process.ts';
import type { RunResult } from './run-process.ts';

export interface AttachedIO {
  readonly runAttached: AttachedRunner;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// Prints what the runner kept, except a stdout that the caller asked for, and ends the script with a
// failed command's exit code, as bash's errexit does.
export async function runAttachedOrExit(
  io: Readonly<AttachedIO>,
  argv: readonly string[],
  options: Readonly<AttachedRunOptions> = {},
): Promise<RunResult> {
  const result = await io.runAttached(argv, options);

  if (options.captureStdout !== true) {
    io.printOut(result.stdout.toString());
  }

  io.printErr(result.stderr.toString());

  if (result.exitCode !== 0) {
    throw new ExitError(result.exitCode, '');
  }

  return result;
}
