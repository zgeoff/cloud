// Sends SIGKILL to the process and every process below it, as Claude Code does to a background
// hook. A process that left the tree, such as one its parent no longer waits for, keeps running.
export function removeProcessTree(pid: number): void {
  const children = Bun.spawnSync(['pgrep', '-P', String(pid)])
    .stdout.toString()
    .split('\n')
    .filter((line) => line !== '');

  for (const child of children) {
    removeProcessTree(Number(child));
  }

  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // the process has exited
  }
}
