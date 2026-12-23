import { expect, mock, test } from 'bun:test';
import { makeImpzRenameCheck } from './make-impz-rename-check.ts';

test.each([
  [0, true],
  [1, false],
  [2, false],
])('it keeps the answer of an impz whose help exits %d', async (exitCode, renamed) => {
  const runHelp = mock(() => Promise.resolve({ exitCode }));
  const check = makeImpzRenameCheck();
  const answers = [await check(runHelp), await check(runHelp)];

  expect(answers).toStrictEqual([renamed, renamed]);
  expect(runHelp).toHaveBeenCalledTimes(1);
});

test.each([
  ['ssh failed', { exitCode: 255 }],
  ['podman found no container', { exitCode: 125 }],
  ['impz did not start', { exitCode: 127 }],
  ['a signal stopped it', { exitCode: 143 }],
  ['it timed out', { exitCode: 1, timedOut: true }],
])('it asks again when %s', async (_reason, failed) => {
  const results = [failed, { exitCode: 0 }];
  const runHelp = mock(() => Promise.resolve(results.shift() ?? { exitCode: 97 }));
  const check = makeImpzRenameCheck();
  const answers = [await check(runHelp), await check(runHelp), await check(runHelp)];

  expect(answers).toStrictEqual([false, true, true]);
  expect(runHelp).toHaveBeenCalledTimes(2);
});
