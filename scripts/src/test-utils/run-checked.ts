import { run } from '@zgeoff/testing/process';
import type { RunOptions, RunResult } from '@zgeoff/testing/process';

// Runs a command that a test arranges or reads state with, and fails the test with the command's
// output when it exits non-zero.
export async function runChecked(
  command: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  const result = await run(command, options);

  if (result.exitCode !== 0) {
    throw new Error(
      `${command.join(' ')} exited ${result.exitCode}:\n${result.stdout}${result.stderr}`,
    );
  }

  return result;
}
