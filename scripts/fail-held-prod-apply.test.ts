import { expect, mock, test } from 'bun:test';
import { failHeldProdApply } from './fail-held-prod-apply.ts';

function setupTest() {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return {
    printOut,
    printErr,
    fail: (outcome: string, revision: string) =>
      failHeldProdApply({ outcome, revision, printOut, printErr }),
  };
}

test('it fails a held run and names the runbook section to follow', () => {
  const ctx = setupTest();
  const exitCode = ctx.fail('held', '2222222222222222222222222222222222222222');

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout:
      '::error::The guard held the apply of revision 2222222222222222222222222222222222222222, so prod is behind main. Follow docs/runbooks/prod-apply.md#answer-a-held-run.\n',
    stderr: '',
  });
});

test('it passes a run that applied', () => {
  const ctx = setupTest();
  const exitCode = ctx.fail('apply', '2222222222222222222222222222222222222222');

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

test('it refuses an outcome it does not know as a usage error', () => {
  const ctx = setupTest();
  const exitCode = ctx.fail('Held', '2222222222222222222222222222222222222222');

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: "fail-held-prod-apply: OUTCOME is 'Held', not apply or held\n",
  });
});

test('it refuses a missing revision as a usage error', () => {
  const ctx = setupTest();
  const exitCode = ctx.fail('held', '');

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 2, stdout: '', stderr: 'fail-held-prod-apply: set REVISION\n' });
});
