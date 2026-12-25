// It imports nothing: the agent image's git archive runs scripts from a clone without node_modules.

// The argv that gives the command its stdin through a pipe. op reads `-` from a pipe only, and Bun
// hands a child a Buffer as a regular file. exec makes the command the spawned process, so a signal
// reaches it and its exit code is the child's.
export function toPipedStdinArgv(argv: readonly string[]): string[] {
  return ['bash', '-c', 'exec "$@" < <(cat)', 'bash', ...argv];
}
