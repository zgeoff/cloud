import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

// The empty output and summary files that the runner creates before a step runs.
async function setupTest() {
  const temp = createTempDir('decide-prod-outcome-');
  const output = join(temp.path, 'output');
  const summary = join(temp.path, 'summary');

  await writeFile(output, '');
  await writeFile(summary, '');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'decide-prod-outcome.sh'),
    args: [],
    commands: [],
    env: { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
    output,
    summary,
  };
}

test('it decides an apply of a plan the guard passes on a push', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, VERDICT: 'apply', REVISION: '2222222222222222222222222222222222222222' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('outcome=apply\n');

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it ends a held plan as held and names the revision to apply by hand', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, VERDICT: 'hold', REVISION: '2222222222222222222222222222222222222222' },
  });

  expect(result).toStrictEqual({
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

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, REVISION: '2222222222222222222222222222222222222222' },
  });

  expect(result).toStrictEqual({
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

  const result = await runBashScript({
    ...ctx,
    env: { ...ctx.env, VERDICT: 'Apply', REVISION: '2222222222222222222222222222222222222222' },
  });

  expect(result).toStrictEqual({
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
  const result = await runBashScript({ ...ctx, env: { ...ctx.env, VERDICT: 'hold' } });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'decide-prod-outcome: set REVISION\n',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});
