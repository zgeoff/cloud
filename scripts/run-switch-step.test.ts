import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

// A command that prints its argument and exits with the status it is given, and the empty output
// and summary files that the runner creates before a step runs.
async function setupTest() {
  const temp = createTempDir('run-switch-step-');
  const stubDirectory = join(temp.path, 'bin');
  const output = join(temp.path, 'output');
  const summary = join(temp.path, 'summary');

  await writeFile(output, '');
  await writeFile(summary, '');

  createStubBin(stubDirectory, 'step', {
    script: '#!/bin/sh\necho "step said $1" >&2\necho "step printed $1"\nexit "$2"\n',
  });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'run-switch-step.sh'),
    commands: ['dirname'],
    env: { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
    output,
    summary,
  };
}

test('it passes a command that succeeds and writes nothing', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['step', 'ok', '0'] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'step printed ok\n',
    stderr: 'step said ok\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['step', 'ok', '0']]);

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('');

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it marks a command that exits with a non-zero status as failed and keeps its status', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['step', 'fail', '70'] });

  expect(result).toStrictEqual({
    exitCode: 70,
    stdout:
      "step printed fail\n::error::The host switch failed (exit 70). Read the step's log: docs/runbooks/prod-apply.md#read-a-failed-or-skipped-switch.\n",
    stderr: 'step said fail\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['step', 'fail', '70']]);

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('outcome=failed\n');
});

test('it marks a command that exits 3 as failed, like any other status', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: ['step', 'x', '3'] });

  const line =
    "The host switch failed (exit 3). Read the step's log: docs/runbooks/prod-apply.md#read-a-failed-or-skipped-switch.";

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: `step printed x\n::error::${line}\n`,
    stderr: 'step said x\n',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('outcome=failed\n');
});

test('it fails with a usage error when it gets no command', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: run-switch-step.sh <command> [<argument>…]\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test("it names the home server's runbook when its step fails", async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    args: ['step', 'x', '1'],
    env: { ...ctx.env, SWITCH_TARGET: 'geoffcloud-home' },
  });

  const line =
    "The home server's switch failed (exit 1). Read the step's log: docs/runbooks/home-server.md#read-a-failed-switch.";

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: `step printed x\n::error::${line}\n`,
    stderr: 'step said x\n',
  });

  const outputText = await Bun.file(ctx.output).text();

  expect(outputText).toBe('outcome=failed\n');

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe(`${line}\n`);
});
