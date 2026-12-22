import { expect, test } from 'bun:test';
import { createKeyedLock } from './create-keyed-lock.ts';

test('#createKeyedLock runs the work of one key one at a time, in order', async () => {
  const lock = createKeyedLock();
  const events: string[] = [];
  const release = Promise.withResolvers<void>();

  const first = lock.run('a', async () => {
    events.push('first start');

    await release.promise;

    events.push('first end');
  });

  const second = lock.run('a', () => {
    events.push('second');

    return Promise.resolve();
  });

  release.resolve();

  await Promise.all([first, second]);

  expect(events).toStrictEqual(['first start', 'first end', 'second']);
});

test('#createKeyedLock lets the work of another key run while one key waits', async () => {
  const lock = createKeyedLock();
  const events: string[] = [];
  const release = Promise.withResolvers<void>();

  const slow = lock.run('a', async () => {
    await release.promise;

    events.push('a');
  });

  const quick = lock.run('b', () => {
    events.push('b');

    return Promise.resolve();
  });

  await quick;

  release.resolve();

  await slow;

  expect(events).toStrictEqual(['b', 'a']);
});

test('#createKeyedLock runs the next work of a key after work that threw', async () => {
  const lock = createKeyedLock();
  const failed = lock.run('a', () => Promise.reject(new Error('boom')));
  const next = lock.run('a', () => Promise.resolve('done'));

  const result = await next.catch(() => 'next failed');

  await expect(failed).rejects.toThrow('boom');

  expect(result).toBe('done');
});
