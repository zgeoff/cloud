// Sends SIGKILL to the process and every process below it, as Claude Code does to a background hook.
// Each parent dies before its children, because a shell whose child dies first can exit by itself.
// A process that left the tree keeps running.
export function removeProcessTree(pid: number): void {
  const children = Bun.spawnSync(['pgrep', '-P', String(pid)])
    .stdout.toString()
    .split('\n')
    .filter((line) => line !== '');

  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // the process has exited
  }

  for (const child of children) {
    removeProcessTree(Number(child));
  }
}
