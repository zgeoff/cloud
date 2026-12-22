import { expect, test } from 'bun:test';
import { isLeaseTimeWithin } from './is-lease-time-within.ts';

test.each([
  { time: 'in the second of the start', value: '2026-10-20T05:41:00.000000Z', within: true },
  { time: 'in the second of the end', value: '2026-10-20T05:41:02.000000Z', within: true },
  { time: 'before the start', value: '2026-10-20T05:40:59.000000Z', within: false },
  { time: 'after the end', value: '2026-10-20T05:41:03.000000Z', within: false },
  { time: 'without its microseconds', value: '2026-10-20T05:41:01Z', within: false },
  { time: 'that is no string', value: 1_792_474_861, within: false },
])('it judges a time $time', (row) => {
  const startMs = Date.parse('2026-10-20T05:41:00.750Z');
  const endMs = Date.parse('2026-10-20T05:41:02.250Z');

  expect(isLeaseTimeWithin(row.value, startMs, endMs)).toBe(row.within);
});
