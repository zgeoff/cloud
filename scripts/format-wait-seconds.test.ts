import { expect, test } from 'bun:test';
import { formatWaitSeconds } from './format-wait-seconds.ts';

test.each([
  { durationMs: 0, expected: '0.0 s' },
  { durationMs: 200, expected: '0.2 s' },
  { durationMs: 200.4, expected: '0.3 s' },
  { durationMs: 14_999.9, expected: '15.0 s' },
  { durationMs: 15_000.1, expected: '15.1 s' },
])('it formats a wait of $durationMs ms as $expected', (row) => {
  expect(formatWaitSeconds(row.durationMs)).toBe(row.expected);
});
