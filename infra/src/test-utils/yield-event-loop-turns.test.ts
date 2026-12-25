import { expect, test } from 'bun:test';
import { yieldEventLoopTurns } from './yield-event-loop-turns.ts';

test('it runs work queued up to the given number of turns ahead before it returns', async () => {
  const ran: string[] = [];

  setImmediate(() => {
    setImmediate(() => {
      ran.push('second turn');
    });
  });

  await yieldEventLoopTurns(3);

  expect(ran).toStrictEqual(['second turn']);
});
