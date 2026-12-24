// Lets the event loop run the given number of turns, so work queued in that time, such as a Pulumi
// registration whose inputs resolved, runs before the caller goes on.
export async function yieldEventLoopTurns(turns: number): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
}
