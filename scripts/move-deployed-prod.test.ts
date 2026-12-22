import { expect, mock, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { moveDeployedProd } from './move-deployed-prod.ts';
import type { Runner } from './run-process.ts';
import { buildStubRefGH } from './src/test-utils/build-stub-ref-gh.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

function setupTest() {
  const temp = createTempDir('move-deployed-prod-');
  const summary = join(temp.path, 'summary');
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return {
    summary,
    printOut,
    printErr,
    move: (run: Runner, args: readonly string[]) =>
      moveDeployedProd({
        run,
        args,
        repository: 'zgeoff/cloud',
        summaryPath: summary,
        printOut,
        printErr,
      }),

    // the one call the script makes
    patch: [
      'gh',
      'api',
      '--method',
      'PATCH',
      'repos/zgeoff/cloud/git/refs/tags/deployed/prod',
      '-f',
      'sha=3333333333333333333333333333333333333333',
      '-F',
      'force=false',
    ],
  };
}

test('it moves the tag without force and writes the summary', async () => {
  const ctx = setupTest();

  await writeFile(ctx.summary, '## earlier step\n');

  // a move GitHub takes: the updated reference's JSON on stdout, exit 0
  const runner = buildStubRunner(
    buildStubRefGH({
      stdout: '{"ref":"refs/tags/deployed/prod","object":{"type":"commit"}}\n',
    }),
  );

  const exitCode = await ctx.move(runner.run, ['3333333333333333333333333333333333333333']);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: 'deployed/prod moved to 3333333333333333333333333333333333333333.\n',
    stderr: '',
  });

  expect(runner.calls.map((call) => call.argv)).toStrictEqual([ctx.patch]);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe(
    '## earlier step\ndeployed/prod moved to 3333333333333333333333333333333333333333.\n',
  );
});

test('it fails with ghs status and writes no summary when github refuses the move', async () => {
  const ctx = setupTest();

  await writeFile(ctx.summary, '');

  // a move that is not a fast forward: GitHub's 422 body on stdout, gh's line on stderr, exit 1
  const runner = buildStubRunner(
    buildStubRefGH({
      stdout:
        '{"message":"Update is not a fast forward","documentation_url":"https://docs.github.com/rest/git/refs#update-a-reference","status":"422"}\n',
      stderr: 'gh: Update is not a fast forward (HTTP 422)\n',
      exitCode: 1,
    }),
  );

  const exitCode = await ctx.move(runner.run, ['3333333333333333333333333333333333333333']);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'gh: Update is not a fast forward (HTTP 422)\n',
  });

  expect(runner.calls.map((call) => call.argv)).toStrictEqual([ctx.patch]);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test.each([
  { title: 'a repository', variable: 'GITHUB_REPOSITORY', repository: '', summaryPath: 'summary' },
  {
    title: 'a step summary',
    variable: 'GITHUB_STEP_SUMMARY',
    repository: 'zgeoff/cloud',
    summaryPath: '',
  },
])('it fails before gh runs without $title', async (row) => {
  const ctx = setupTest();
  const runner = buildStubRunner();

  const exitCode = await moveDeployedProd({
    run: runner.run,
    args: ['3333333333333333333333333333333333333333'],
    repository: row.repository,
    summaryPath: row.summaryPath,
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `move-deployed-prod: ${row.variable}: parameter null or not set\n`,
  });

  expect(runner.calls).toStrictEqual([]);
});

test('it rejects a missing revision with its usage', async () => {
  const ctx = setupTest();
  const runner = buildStubRunner();

  const exitCode = await ctx.move(runner.run, []);

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: move-deployed-prod.ts <revision>\n',
  });

  expect(runner.calls).toStrictEqual([]);
});
