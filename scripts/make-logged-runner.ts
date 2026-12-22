import type { AttachedRunner } from './run-attached-process.ts';

// Makes a runner that appends a command's output to the log, in the order the command writes it. A
// stdout that the caller keeps stays out of the log.
export function makeLoggedRunner(runAttached: AttachedRunner, logPath: string): AttachedRunner {
  return (argv, options = {}) => {
    const redirect = options.captureStdout === true ? '2>> "$log"' : '>> "$log" 2>&1';

    return runAttached(
      ['bash', '-c', `log="$1"; shift; exec "$@" ${redirect}`, 'bash', logPath, ...argv],
      options,
    );
  };
}
