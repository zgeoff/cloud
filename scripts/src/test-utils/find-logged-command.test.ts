import { expect, test } from 'bun:test';
import { makeLoggedRunner } from '../../make-logged-runner.ts';
import { buildStubRunner } from './build-stub-runner.ts';
import { findLoggedCommand } from './find-logged-command.ts';

test.each([
  { keeps: 'keeps', captureStdout: true },
  { keeps: 'drops', captureStdout: false },
])('it finds the command, the log and that the caller $keeps its stdout', async (row) => {
  const runner = buildStubRunner(() => ({}));
  const run = makeLoggedRunner(runner.run, '/srv/build.log');

  await run(['tool', 'an arg'], { captureStdout: row.captureStdout });

  expect(findLoggedCommand(runner.calls[0]?.argv ?? [])).toStrictEqual({
    argv: ['tool', 'an arg'],
    logPath: '/srv/build.log',
    keepsStdout: row.captureStdout,
  });
});

test('it finds nothing in a bash call of another shape', () => {
  expect(findLoggedCommand(['bash', '-c', 'echo hello'])).toBeUndefined();
});
