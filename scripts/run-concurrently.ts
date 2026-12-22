// It imports nothing outside Bun: the nixos-checks job runs scripts without node_modules.

// Runs at most `limit` calls at once, and returns their results in the items' order. After a call
// fails it starts no other, and throws that failure once the calls already running have ended.
export async function runConcurrently<Item, Result>(
  items: readonly Item[],
  limit: number,
  run: (item: Item) => Promise<Result>,
): Promise<readonly Result[]> {
  const results: Result[] = [];
  const queue = items.entries();
  let hasFailed = false;

  const runQueue = async () => {
    for (const [index, item] of queue) {
      if (hasFailed) {
        return;
      }

      try {
        results[index] = await run(item);
      } catch (error) {
        hasFailed = true;
        throw error;
      }
    }
  };

  const workers = Array.from({ length: limit }, runQueue);

  try {
    await Promise.all(workers);
  } finally {
    await Promise.allSettled(workers);
  }

  return results;
}
