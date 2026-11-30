export interface KeyedLock {
  readonly run: <Result>(key: string, work: () => Promise<Result>) => Promise<Result>;
}

export function createKeyedLock(): KeyedLock {
  const tails = new Map<string, Promise<void>>();

  return {
    run: async <Result>(key: string, work: () => Promise<Result>): Promise<Result> => {
      const previous = tails.get(key) ?? Promise.resolve();
      const turn = Promise.withResolvers<void>();

      tails.set(key, turn.promise);

      await previous;

      try {
        return await work();
      } finally {
        turn.resolve();

        if (tails.get(key) === turn.promise) {
          tails.delete(key);
        }
      }
    },
  };
}
