// It imports nothing outside Bun: the agent image's git archive runs scripts from a clone without
// node_modules.

export interface RunOptions {
  // the whole of the child's stdin; without it, the child reads /dev/null
  readonly stdin?: Buffer;

  readonly timeoutMs?: number;

  // the child and its descendants get SIGTERM when this aborts, which no timeout reports
  readonly signal?: AbortSignal;

  // the child and its descendants get SIGKILL when this aborts, for one that outlives its SIGTERM
  readonly forceStop?: AbortSignal;
  readonly cwd?: string;

  // the child's whole environment; without it, the child inherits this process's
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface RunResult {
  // a child killed by a signal exits 128 plus the signal's number, as bash reports it; a program
  // that is not installed exits 127
  readonly exitCode: number;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  readonly timedOut: boolean;
}

export type Runner = (argv: readonly string[], options?: RunOptions) => Promise<RunResult>;

export async function runProcess(
  argv: readonly string[],
  options: Readonly<RunOptions> = {},
): Promise<RunResult> {
  // A child that the caller can stop leads a process group of its own, so the stop reaches the
  // descendants that hold its pipes. Any other child stays in this process's group, where a
  // terminal's Ctrl-C reaches it.
  const ownGroup = options.signal !== undefined || options.forceStop !== undefined;
  const spawned = trySpawn(argv, options, ownGroup);

  if (spawned instanceof Error) {
    return buildMissingProgramResult(argv, spawned);
  }

  const stops = subscribeToStops({ spawned, ownGroup }, options);

  const [stdout, stderr] = await Promise.all([
    readPipe(spawned.stdout, stops.release),
    readPipe(spawned.stderr, stops.release),
    stops.waitForExit(),
  ]);

  stops.unsubscribe();

  return {
    exitCode: getExitCode(spawned),
    stdout,
    stderr,
    timedOut: stops.hasTimedOut(),
  };
}

function trySpawn(argv: readonly string[], options: Readonly<RunOptions>, ownGroup: boolean) {
  try {
    return Bun.spawn([...argv], {
      stdin: options.stdin ?? 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',

      // Bun starts a detached child with setsid, which makes it the leader of a new group
      detached: ownGroup,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: { ...options.env } }),
    });
  } catch (error) {
    // Bun throws when the program is missing, where bash prints "command not found"
    return error instanceof Error ? error : new Error(String(error));
  }
}

function buildMissingProgramResult(argv: readonly string[], error: Error): RunResult {
  return {
    exitCode: 127,
    stdout: Buffer.alloc(0),
    stderr: Buffer.from(`${argv[0] ?? ''}: ${error.message}\n`),
    timedOut: false,
  };
}

const defaultTimeoutMs = 600_000;
const releaseDelayMs = 100;

interface Child {
  readonly spawned: Readonly<Pick<Bun.Subprocess, 'pid' | 'kill' | 'exited'>>;
  readonly ownGroup: boolean;
}

function subscribeToStops(child: Readonly<Child>, options: Readonly<RunOptions>) {
  const release = new AbortController();

  // the flag, not the signal, marks a timeout: a child can also die of its own SIGTERM
  let timedOut = false;
  let hasExited = false;
  let isForced = false;

  // the group's pipes close as SIGKILL ends its processes; one still open this long after the child
  // exits belongs to a descendant that left the group, and release frees the read of it
  const scheduleRelease = () => {
    setTimeout(() => {
      release.abort();
    }, releaseDelayMs);
  };

  const timer = setTimeout(() => {
    timedOut = true;

    sendSignal(child, 'SIGTERM');
  }, options.timeoutMs ?? defaultTimeoutMs);

  const onStop = () => {
    sendSignal(child, 'SIGTERM');
  };

  const onForceStop = () => {
    sendSignal(child, 'SIGKILL');

    isForced = true;

    if (hasExited) {
      scheduleRelease();
    }
  };

  subscribeToAbort(options.signal, onStop);
  subscribeToAbort(options.forceStop, onForceStop);

  return {
    release: release.signal,
    hasTimedOut: () => timedOut,
    waitForExit: async () => {
      await child.spawned.exited;

      hasExited = true;

      if (isForced) {
        scheduleRelease();
      }
    },
    unsubscribe: () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onStop);
      options.forceStop?.removeEventListener('abort', onForceStop);
    },
  };
}

function sendSignal(child: Readonly<Child>, signal: 'SIGTERM' | 'SIGKILL') {
  if (!child.ownGroup) {
    child.spawned.kill(signal);

    return;
  }

  try {
    process.kill(-child.spawned.pid, signal);
  } catch {
    // ESRCH: every process of the group has exited
  }
}

function subscribeToAbort(signal: AbortSignal | undefined, listener: () => void) {
  if (signal?.aborted === true) {
    listener();
  } else {
    signal?.addEventListener('abort', listener, { once: true });
  }
}

async function readPipe(pipe: ReadableStream<Uint8Array>, release: AbortSignal) {
  const reader = pipe.getReader();
  const chunks: Uint8Array[] = [];
  let cancelling: Promise<void> | undefined;

  const onRelease = () => {
    cancelling = reader.cancel();
  };

  subscribeToAbort(release, onRelease);

  try {
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      chunks.push(read.value);
    }
  } finally {
    release.removeEventListener('abort', onRelease);

    await cancelling;
  }

  return Buffer.concat(chunks);
}

const signalNumbers: Readonly<Record<string, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGKILL: 9,
  SIGPIPE: 13,
  SIGTERM: 15,
};

function getExitCode(
  spawned: Readonly<{ exitCode: number | null; signalCode: NodeJS.Signals | number | null }>,
) {
  if (spawned.exitCode !== null) {
    return spawned.exitCode;
  }

  // Bun gives a signal with no name, such as a real-time one, as its number
  if (typeof spawned.signalCode === 'number') {
    return 128 + spawned.signalCode;
  }

  return 128 + (signalNumbers[spawned.signalCode ?? ''] ?? 0);
}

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
