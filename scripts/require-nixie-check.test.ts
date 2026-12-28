import { expect, mock, test } from 'bun:test';
import { requireNixieCheck } from './require-nixie-check.ts';

function setupTest() {
  const printOut = mock<(text: string) => void>();

  return {
    printOut,
    require: (doctorOutcome: string) => requireNixieCheck({ doctorOutcome, printOut }),
  };
}

test('it passes when the doctor succeeded', () => {
  const ctx = setupTest();
  const exitCode = ctx.require('success');

  expect({ exitCode, stdout: ctx.printOut.mock.calls.flat().join('') }).toStrictEqual({
    exitCode: 0,
    stdout: "nixie's production check passed\n",
  });
});

test.each([
  { title: 'fails and names the outcome when the doctor failed', outcome: 'failure' },
  { title: 'fails when the doctor was cancelled', outcome: 'cancelled' },
])('it $title', (row) => {
  const ctx = setupTest();
  const exitCode = ctx.require(row.outcome);

  expect({ exitCode, stdout: ctx.printOut.mock.calls.flat().join('') }).toStrictEqual({
    exitCode: 1,
    stdout: `::error::nixie's production check ended '${row.outcome}'; the apply job's step Check nixie with its doctor logs why\n`,
  });
});

test('it fails when the doctor gave no outcome', () => {
  const ctx = setupTest();
  const exitCode = ctx.require('');

  expect({ exitCode, stdout: ctx.printOut.mock.calls.flat().join('') }).toStrictEqual({
    exitCode: 1,
    stdout:
      "::error::nixie's production check ended ''; the apply job's step Check nixie with its doctor logs why\n",
  });
});
