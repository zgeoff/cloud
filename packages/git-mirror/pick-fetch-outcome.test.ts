import { expect, test } from 'bun:test';
import { pickFetchOutcome } from './pick-fetch-outcome.ts';

test.each([
  [
    'a fetch that succeeded',
    { exitCode: 0, stdout: '', stderr: '', timedOut: false },
    10,
    'ok' as const,
  ],
  [
    'a fetch that succeeded past the size limit',
    { exitCode: 0, stdout: '', stderr: '', timedOut: false },
    101,
    'oversize' as const,
  ],
  [
    'a failed fetch past the size limit, whatever its error',
    { exitCode: 128, stdout: '', stderr: 'returned error: 404', timedOut: false },
    101,
    'oversize' as const,
  ],
  [
    'a fetch refused as missing',
    { exitCode: 128, stdout: '', stderr: 'returned error: 404', timedOut: false },
    10,
    'gone' as const,
  ],
  [
    'a fetch that failed with a 5xx',
    { exitCode: 128, stdout: '', stderr: 'returned error: 503', timedOut: false },
    10,
    'failed' as const,
  ],
  [
    'a fetch that ran out of time',
    { exitCode: 137, stdout: '', stderr: 'returned error: 404', timedOut: true },
    10,
    'failed' as const,
  ],
])('#pickFetchOutcome picks the outcome of %s', (_title, fetched, sizeBytes, expected) => {
  expect(pickFetchOutcome({ fetched, sizeBytes, mirrorLimitBytes: 100 })).toBe(expected);
});
