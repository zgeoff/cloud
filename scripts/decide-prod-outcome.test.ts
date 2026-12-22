import { expect, mock, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { decideProdOutcome } from './decide-prod-outcome.ts';

// The empty output and summary files that the runner creates before a step runs.
async function setupTest() {
  const temp = createTempDir('decide-prod-outcome-');
  const output = join(temp.path, 'output');
  const summary = join(temp.path, 'summary');
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  await writeFile(output, '');
  await writeFile(summary, '');

  return {
    output,
    summary,
    printOut,
    printErr,
    decide: (verdict: string, revision: string) =>
      decideProdOutcome({
        verdict,
        revision,
        outputPath: output,
        summaryPath: summary,
        printOut,
        printErr,
      }),
  };
}

test('it decides an apply of a plan the guard passes on a push', async () => {
  const ctx = await setupTest();
  const exitCode = await ctx.decide('apply', '2222222222222222222222222222222222222222');

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('outcome=apply\n');

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it ends a held plan as held and names the revision to apply by hand', async () => {
  const ctx = await setupTest();
  const exitCode = await ctx.decide('hold', '2222222222222222222222222222222222222222');

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout:
      '::notice::The guard held the apply. To apply this plan, apply revision 2222222222222222222222222222222222222222 by hand: docs/runbooks/prod-apply.md#apply-by-hand.\n',
    stderr: '',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('outcome=held\n');

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe(
    'The guard held the apply. To apply this plan, apply revision 2222222222222222222222222222222222222222 by hand: docs/runbooks/prod-apply.md#apply-by-hand.\n',
  );
});

test('it fails when the guard gave no verdict', async () => {
  const ctx = await setupTest();
  const exitCode = await ctx.decide('', '2222222222222222222222222222222222222222');

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "decide-prod-outcome: the guard gave no verdict to act on: ''\n",
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it fails on a verdict it does not know', async () => {
  const ctx = await setupTest();
  const exitCode = await ctx.decide('Apply', '2222222222222222222222222222222222222222');

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "decide-prod-outcome: the guard gave no verdict to act on: 'Apply'\n",
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it refuses a missing revision as a usage error', async () => {
  const ctx = await setupTest();
  const exitCode = await ctx.decide('hold', '');

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'decide-prod-outcome: set REVISION\n',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});
