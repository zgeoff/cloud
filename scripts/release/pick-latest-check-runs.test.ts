import { expect, test } from 'bun:test';
import { pickLatestCheckRuns } from './pick-latest-check-runs.ts';

test('it drops a failed run that a later run of the same check replaced', () => {
  expect(
    pickLatestCheckRuns([
      {
        run: { workflow: 'PR', name: 'checks', status: 'COMPLETED', conclusion: 'SUCCESS' },
        finishedAtMs: 2000,
      },
      {
        run: { workflow: 'PR', name: 'checks', status: 'COMPLETED', conclusion: 'FAILURE' },
        finishedAtMs: 1000,
      },
    ]),
  ).toStrictEqual([{ workflow: 'PR', name: 'checks', status: 'COMPLETED', conclusion: 'SUCCESS' }]);
});

test('it drops a passed run that a later run of the same check replaced', () => {
  expect(
    pickLatestCheckRuns([
      {
        run: { workflow: 'PR', name: 'checks', status: 'COMPLETED', conclusion: 'SUCCESS' },
        finishedAtMs: 1000,
      },
      {
        run: { workflow: 'PR', name: 'checks', status: 'COMPLETED', conclusion: 'FAILURE' },
        finishedAtMs: 2000,
      },
    ]),
  ).toStrictEqual([{ workflow: 'PR', name: 'checks', status: 'COMPLETED', conclusion: 'FAILURE' }]);
});

test('it keeps an unfinished run whatever its finish time', () => {
  expect(
    pickLatestCheckRuns([
      {
        run: { workflow: 'PR', name: 'checks', status: 'COMPLETED', conclusion: 'SUCCESS' },
        finishedAtMs: 2000,
      },
      {
        run: { workflow: 'PR', name: 'checks', status: 'QUEUED', conclusion: null },
        finishedAtMs: 0,
      },
    ]),
  ).toStrictEqual([
    { workflow: 'PR', name: 'checks', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { workflow: 'PR', name: 'checks', status: 'QUEUED', conclusion: null },
  ]);
});

test('it keeps checks of the same name from different workflows', () => {
  expect(
    pickLatestCheckRuns([
      {
        run: { workflow: 'PR', name: 'checks', status: 'COMPLETED', conclusion: 'FAILURE' },
        finishedAtMs: 1000,
      },
      {
        run: { workflow: 'image', name: 'checks', status: 'COMPLETED', conclusion: 'SUCCESS' },
        finishedAtMs: 2000,
      },
    ]),
  ).toStrictEqual([
    { workflow: 'PR', name: 'checks', status: 'COMPLETED', conclusion: 'FAILURE' },
    { workflow: 'image', name: 'checks', status: 'COMPLETED', conclusion: 'SUCCESS' },
  ]);
});
