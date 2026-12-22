import { expect, test } from 'bun:test';
import { runConcurrently } from './run-concurrently.ts';

test('it returns the results in the order of the items when a later call ends first', async () => {
  const first = Promise.withResolvers<string>();

  const results = await runConcurrently(['brew', 'pour'], 2, (item) => {
    if (item === 'brew') {
      return first.promise;
    }

    first.resolve('BREW');

    return Promise.resolve('POUR');
  });

  expect(results).toStrictEqual(['BREW', 'POUR']);
});

test('it runs as many calls at once as the limit and no more', async () => {
  let running = 0;
  let most = 0;

  await runConcurrently([1, 2, 3, 4, 5], 2, async () => {
    running += 1;
    most = Math.max(most, running);

    await Promise.resolve();

    running -= 1;
  });

  expect(most).toBe(2);
});

test('it returns no results for no items', async () => {
  const results = await runConcurrently([], 2, () => Promise.resolve('BREW'));

  expect(results).toStrictEqual([]);
});

test('it starts no other call after a failure and throws once the running call has ended', async () => {
  const slow = Promise.withResolvers<string>();
  const events: string[] = [];

  const results = runConcurrently(['spill', 'brew', 'pour'], 2, async (item) => {
    events.push(`start ${item}`);

    if (item === 'spill') {
      setImmediate(() => {
        slow.resolve('BREW');
      });

      throw new Error('the cup fell');
    }

    await slow.promise;

    events.push(`end ${item}`);

    return item;
  });

  await expect(results).rejects.toThrowWithMessage(Error, 'the cup fell');

  expect(events).toStrictEqual(['start spill', 'start brew', 'end brew']);
});
