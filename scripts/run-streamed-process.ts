// It imports nothing outside Bun: the host's drift check runs scripts from a store tree without
// node_modules.

import { constants } from 'node:os';
import { buildMissingProgramResult } from './build-missing-program-result.ts';
import { getExitCode } from './get-exit-code.ts';
import type { RunResult } from './run-process.ts';

export interface StreamedRunOptions {
  // the whole of the child's stdin; without it, the child reads this process's
  readonly stdin?: Buffer;

  readonly cwd?: string;

  // the child's whole environment; without it, the child inherits this process's
  readonly env?: Readonly<Record<string, string | undefined>>;

  // each gets its stream's text as it comes
  readonly printOut?: (text: string) => void;
  readonly printErr?: (text: string) => void;

  // sends the child's stderr into its stdout, in the order the child writes them
  readonly mergeStderr?: boolean;
}

// a Runner for a command that runs as long as it needs, whose output prints as it comes
export type StreamedRunner = (
  argv: readonly string[],
  options?: StreamedRunOptions,
) => Promise<RunResult>;

// Runs the child with no timeout, in a process group of its own, which gets each SIGINT, SIGTERM and
// SIGHUP of this process once. This process then waits for the child to exit, for 10 s at most, and
// ends by the first of those signals itself.
export async function runStreamedProcess(
  argv: readonly string[],
  options: Readonly<StreamedRunOptions> = {},
): Promise<RunResult> {
  // subscribed before the spawn, so no signal ends this process while the child lives on
  const signals = subscribeToSignals();
  const spawned = trySpawn(argv, options);

  if (spawned instanceof Error) {
    signals.unsubscribe();

    return printMissingProgram(argv, spawned, options);
  }

  signals.setGroup(spawned.pid);

  const [stdout, stderr] = await Promise.all([
    readPrinted(spawned.stdout, options.printOut),
    readPrinted(spawned.stderr, options.printErr),
    spawned.exited,
  ]);

  signals.unsubscribe();

  const received = signals.findReceived();

  if (received !== undefined) {
    process.kill(process.pid, received);
  }

  return {
    exitCode: received === undefined ? getExitCode(spawned) : 128 + constants.signals[received],
    stdout,
    stderr,
    timedOut: false,
  };
}

const forwarded = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

type Forwarded = (typeof forwarded)[number];

const stopGraceMs = 10_000;

function subscribeToSignals() {
  const received = new Set<Forwarded>();

  let group: number | undefined;
  let grace: Timer | undefined;

  const unsubscribe = () => {
    clearTimeout(grace);

    for (const listener of listeners) {
      process.off(listener.signal, listener.onSignal);
    }
  };

  const listeners = forwarded.map((signal) => {
    const onSignal = () => {
      // a second SIGTERM would force pulumi to quit mid-update
      if (received.has(signal)) {
        return;
      }

      received.add(signal);

      sendToGroup(group, signal);

      grace ??= setTimeout(() => {
        unsubscribe();

        process.kill(process.pid, signal);
      }, stopGraceMs);
    };

    process.on(signal, onSignal);

    return { signal, onSignal };
  });

  return {
    unsubscribe,
    setGroup: (pid: number) => {
      group = pid;
    },
    findReceived: (): Forwarded | undefined => [...received][0],
  };
}

function sendToGroup(group: number | undefined, signal: Forwarded) {
  if (group === undefined) {
    return;
  }

  try {
    process.kill(-group, signal);
  } catch {
    // ESRCH: every process of the group has exited
  }
}

function trySpawn(argv: readonly string[], options: Readonly<StreamedRunOptions>) {
  // two pipes would lose the order of the lines, so bash gives the child one pipe for both streams
  const command =
    options.mergeStderr === true ? ['bash', '-c', 'exec "$@" 2>&1', 'bash', ...argv] : [...argv];

  try {
    return Bun.spawn(command, {
      stdin: options.stdin ?? 'inherit',
      stdout: 'pipe',
      stderr: 'pipe',

      // Bun starts a detached child with setsid, which makes it the leader of a new group
      detached: true,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: { ...options.env } }),
    });
  } catch (error) {
    // Bun throws when the program is missing, where bash prints "command not found"
    return error instanceof Error ? error : new Error(String(error));
  }
}

// the reason goes where the stderr of a child that started would go
function printMissingProgram(
  argv: readonly string[],
  error: Error,
  options: Readonly<StreamedRunOptions>,
): RunResult {
  const missing = buildMissingProgramResult(argv, error);
  const reason = missing.stderr.toString();

  if (options.mergeStderr === true) {
    options.printOut?.(reason);

    return { ...missing, stdout: missing.stderr, stderr: missing.stdout };
  }

  options.printErr?.(reason);

  return missing;
}

async function readPrinted(
  pipe: ReadableStream<Uint8Array>,
  print: ((text: string) => void) | undefined,
): Promise<Buffer> {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

  const chunks: Uint8Array[] = [];

  const printText = (text: string) => {
    if (text !== '') {
      print?.(text);
    }
  };

  for await (const chunk of pipe) {
    chunks.push(chunk);

    printText(decoder.decode(chunk, { stream: true }));
  }

  printText(decoder.decode());

  return Buffer.concat(chunks);
}
