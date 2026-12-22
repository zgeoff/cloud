import { expect, mock, test } from 'bun:test';
import { ExitError } from './exit-error.ts';
import type { AttachedIO } from './run-attached-or-exit.ts';
import { runAttachedOrExit } from './run-attached-or-exit.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';

function setupTest(answer: Readonly<StubAnswer>) {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();
  const io: AttachedIO = { runAttached: buildStubRunner(() => answer).run, printOut, printErr };

  return {
    io,
    readPrinted: () => ({
      stdout: printOut.mock.calls.flat().join(''),
      stderr: printErr.mock.calls.flat().join(''),
    }),
  };
}

test('it prints what the runner kept', async () => {
  const ctx = setupTest({ stdout: 'out\n', stderr: 'err\n' });

  await runAttachedOrExit(ctx.io, ['tool']);

  expect(ctx.readPrinted()).toStrictEqual({ stdout: 'out\n', stderr: 'err\n' });
});

test('it returns a captured stdout and prints none of it', async () => {
  const ctx = setupTest({ stdout: 'out\n', stderr: 'err\n' });

  const result = await runAttachedOrExit(ctx.io, ['tool'], { captureStdout: true });

  expect(result.stdout.toString()).toBe('out\n');
  expect(ctx.readPrinted()).toStrictEqual({ stdout: '', stderr: 'err\n' });
});

test('it ends the script with the exit code of a failed command and adds no message', async () => {
  const ctx = setupTest({ exitCode: 5, stderr: 'err\n' });

  await expect(runAttachedOrExit(ctx.io, ['tool'])).rejects.toStrictEqual(new ExitError(5, ''));

  expect(ctx.readPrinted()).toStrictEqual({ stdout: '', stderr: 'err\n' });
});
