import { expect, test } from 'bun:test';
import { runConcurrently } from './run-concurrently.ts';

test('it returns the results in the order of the items when a later call ends first', async () => {
  const first = Promise.withResolvers<string>();
  const ended: string[] = [];

  const results = await runConcurrently(['brew', 'pour'], 2, async (item) => {
    if (item === 'brew') {
      await first.promise;
    }

    ended.push(item);

    setImmediate(first.resolve);

    return item.toUpperCase();
  });

  expect(ended).toStrictEqual(['pour', 'brew']);
  expect(results).toStrictEqual(['BREW', 'POUR']);
});

test('it runs every item with as many calls at once as the limit and no more', async () => {
  let running = 0;
  let most = 0;

  const results = await runConcurrently([1, 2, 3, 4, 5], 2, async (item) => {
    running += 1;
    most = Math.max(most, running);

    await Promise.resolve();

    running -= 1;

    return item;
  });

  expect(most).toBe(2);
  expect(results).toStrictEqual([1, 2, 3, 4, 5]);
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

test('it throws the failure that came first when a call of an earlier item fails later', async () => {
  const later = Promise.withResolvers<string>();

  const results = runConcurrently(['brew', 'spill'], 2, async (item) => {
    if (item === 'brew') {
      await later.promise;

      throw new Error('the kettle ran dry');
    }

    setImmediate(later.resolve);
    throw new Error('the cup fell');
  });

  await expect(results).rejects.toThrowWithMessage(Error, 'the cup fell');
});
