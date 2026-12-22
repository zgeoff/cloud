// It imports nothing outside Bun: the agent image's git archive runs scripts from a clone without
// node_modules.

import { buildMissingProgramResult } from './build-missing-program-result.ts';
import { getExitCode } from './get-exit-code.ts';
import type { RunResult } from './run-process.ts';

export interface AttachedRunOptions {
  // the whole of the child's stdin; without it, the child reads this process's
  readonly stdin?: Buffer;

  readonly cwd?: string;

  // keeps the child's stdout for the result; without it, it goes to this process's
  readonly captureStdout?: boolean;
}

// a Runner for a command that a person watches or answers, or that runs as long as it needs
export type AttachedRunner = (
  argv: readonly string[],
  options?: AttachedRunOptions,
) => Promise<RunResult>;

// Runs the child on this process's terminal, with no timeout: its stderr, stdin and stdout are this
// process's unless the options say otherwise, so the result holds nothing of them. It gets Ctrl-C
// from the terminal and SIGTERM and SIGHUP from here, and its death by one ends this process too.
export async function runAttachedProcess(
  argv: readonly string[],
  options: Readonly<AttachedRunOptions> = {},
): Promise<RunResult> {
  // subscribed before the spawn, so no signal ends this process while the child lives on
  const signals = subscribeToTerminalSignals();
  const spawned = trySpawnAttached(argv, options);

  if (spawned instanceof Error) {
    signals.unsubscribe();

    return buildMissingProgramResult(argv, spawned);
  }

  signals.setChild(spawned);

  const [stdout] = await Promise.all([
    new Response(spawned.stdout ?? null).arrayBuffer(),
    spawned.exited,
  ]);

  signals.unsubscribe();

  if (typeof spawned.signalCode === 'string' && signals.received.has(spawned.signalCode)) {
    process.kill(process.pid, spawned.signalCode);
  }

  return {
    exitCode: getExitCode(spawned),
    stdout: Buffer.from(stdout),
    stderr: Buffer.alloc(0),
    timedOut: false,
  };
}

function subscribeToTerminalSignals() {
  const received = new Set<NodeJS.Signals>();

  let child: Pick<Bun.Subprocess, 'kill'> | undefined;

  // a terminal sends SIGINT and SIGQUIT to its whole group, so the child has them already, and a
  // second SIGINT would force pulumi to quit mid-update
  const listeners = (['SIGINT', 'SIGQUIT', 'SIGTERM', 'SIGHUP'] as const).map((signal) => {
    const onSignal = () => {
      received.add(signal);

      if (signal === 'SIGTERM' || signal === 'SIGHUP') {
        child?.kill(signal);
      }
    };

    process.on(signal, onSignal);

    return { signal, onSignal };
  });

  return {
    received,
    setChild: (spawned: Pick<Bun.Subprocess, 'kill'>) => {
      child = spawned;
    },
    unsubscribe: () => {
      for (const listener of listeners) {
        process.off(listener.signal, listener.onSignal);
      }
    },
  };
}

function trySpawnAttached(argv: readonly string[], options: Readonly<AttachedRunOptions>) {
  try {
    return Bun.spawn([...argv], {
      stdin: options.stdin ?? 'inherit',
      stdout: options.captureStdout === true ? 'pipe' : 'inherit',
      stderr: 'inherit',
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    });
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}
