import { expect, test } from 'bun:test';
import { toDurationSeconds } from './to-duration-seconds.ts';

test.each([
  ['30s', 30],
  ['5m', 300],
  ['2h', 7200],
  ['0m', 0],
  ['5', undefined],
  ['5d', undefined],
  ['1h30m', undefined],
])('it reads %s as %p seconds', (duration, seconds) => {
  expect(toDurationSeconds(duration)).toBe(seconds);
});
