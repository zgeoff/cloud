import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

// The gh answers follow docs.github.com/en/rest/git/refs#update-a-reference and gh_api's manual,
// read 2026-10-14, unchecked against a real gh. The docs settle neither the 422 message of a move
// that is not a fast forward nor gh's stderr line, so the refused answer needs a real sample.
function setupTest() {
  const temp = createTempDir('move-deployed-prod-');
  const summary = join(temp.path, 'summary');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'move-deployed-prod.sh'),
    commands: ['tee'],
    env: {
      GH_TOKEN: 'gh-token',
      GITHUB_REPOSITORY: 'zgeoff/cloud',
      GITHUB_STEP_SUMMARY: summary,
    },
    summary,

    // the one call the script makes
    patch: [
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
  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [
      {
        args: ctx.patch,
        stdout: '{"ref":"refs/tags/deployed/prod","object":{"type":"commit"}}\n',
      },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['3333333333333333333333333333333333333333'],
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'deployed/prod moved to 3333333333333333333333333333333333333333.\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['gh', ctx.patch].flat()]);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe(
    '## earlier step\ndeployed/prod moved to 3333333333333333333333333333333333333333.\n',
  );
});

test('it fails with ghs status and writes no summary when github refuses the move', async () => {
  const ctx = setupTest();

  await writeFile(ctx.summary, '');

  // a move that is not a fast forward: GitHub's 422 body on stdout, gh's line on stderr, exit 1
  createStubBin(ctx.stubDirectory, 'gh', {
    answers: [
      {
        args: ctx.patch,
        stdout:
          '{"message":"Update is not a fast forward","documentation_url":"https://docs.github.com/rest/git/refs#update-a-reference","status":"422"}\n',
        stderr: 'gh: Update is not a fast forward (HTTP 422)\n',
        exitCode: 1,
      },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['3333333333333333333333333333333333333333'],
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'gh: Update is not a fast forward (HTTP 422)\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['gh', ctx.patch].flat()]);

  const summaryText = await Bun.file(ctx.summary).text();

  expect(summaryText).toBe('');
});

test('it fails before gh runs without a repository', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'gh', { answers: [] });

  const result = await runBashScript({
    ...ctx,
    args: ['3333333333333333333333333333333333333333'],
    env: { GH_TOKEN: 'gh-token', GITHUB_STEP_SUMMARY: ctx.summary },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `${ctx.script}: line 17: GITHUB_REPOSITORY: parameter null or not set\n`,
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it fails before gh runs without a step summary', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'gh', { answers: [] });

  const result = await runBashScript({
    ...ctx,
    args: ['3333333333333333333333333333333333333333'],
    env: { GH_TOKEN: 'gh-token', GITHUB_REPOSITORY: 'zgeoff/cloud' },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `${ctx.script}: line 17: GITHUB_STEP_SUMMARY: parameter null or not set\n`,
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it rejects a missing revision with its usage', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'gh', { answers: [] });

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: move-deployed-prod.sh <revision>\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
