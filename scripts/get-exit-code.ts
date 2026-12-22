// It imports nothing outside Bun: the agent image's git archive runs scripts from a clone without
// node_modules.

const signalNumbers: Readonly<Record<string, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGKILL: 9,
  SIGPIPE: 13,
  SIGTERM: 15,
};

export function getExitCode(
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
