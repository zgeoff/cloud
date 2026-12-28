import { expect, test } from 'bun:test';
import { shouldRetryDoctor } from './should-retry-doctor.ts';

test.each([
  { exitCode: 0, attempt: 1, tries: 3, retry: false },
  { exitCode: 0, attempt: 2, tries: 3, retry: false },
  { exitCode: 1, attempt: 1, tries: 3, retry: true },
  { exitCode: 124, attempt: 2, tries: 3, retry: true },
  { exitCode: 1, attempt: 3, tries: 3, retry: false },
  { exitCode: 1, attempt: 1, tries: 1, retry: false },
])('it retries a failed try that has tries left %j', (row) => {
  expect(shouldRetryDoctor(row)).toBe(row.retry);
});
