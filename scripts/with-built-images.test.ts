import { expect, mock, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createTempDir } from '@zgeoff/testing/fs';
import { HeldSignalError } from './held-signal-error.ts';
import { runAttachedOrExit } from './run-attached-or-exit.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { createLoggedHandler } from './src/test-utils/create-logged-handler.ts';
import type { WithBuiltImagesOptions } from './with-built-images.ts';
import { withBuiltImages } from './with-built-images.ts';

// The build's one command prints two lines and exits with the given code.
function setupTest() {
  const scratch = createTempDir('with-built-images-').path;
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();
  const body = mock(() => Promise.resolve(6));

  const cleanup = buildStubRunner((call) =>
    call.argv.slice(0, 3).join(' ') === 'docker rmi -f'
      ? { exitCode: 1, stderr: 'No such image\n' }
      : undefined,
  );

  return {
    scratch,
    body,
    cleanup,
    runWith: async (runBuild: WithBuiltImagesOptions['runBuild'], builderExitCode = 0) => {
      const runner = buildStubRunner(
        createLoggedHandler((call) =>
          call.argv.join(' ') === 'builder'
            ? { exitCode: builderExitCode, stdout: 'step 1\n\nstep 2\n' }
            : undefined,
        ),
      );

      const exitCode = await withBuiltImages(
        {
          runAttached: runner.run,
          run: cleanup.run,
          printOut,
          printErr,
          tempDirectory: scratch,
          images: ['one:test', 'two:test'],
          failure: 'FAIL the images did not build',
          runBuild,
        },
        body,
      );

      return {
        exitCode,
        stdout: printOut.mock.calls.flat().join(''),
        stderr: printErr.mock.calls.flat().join(''),
      };
    },
  };
}

test('it returns the exit code of the body and prints nothing of a build that passes', async () => {
  const ctx = setupTest();

  const result = await ctx.runWith(async (io, context) => {
    await writeFile(context, '');
    await runAttachedOrExit(io, ['builder']);

    return 0;
  });

  expect(result).toStrictEqual({ exitCode: 6, stdout: '', stderr: '' });

  expect(ctx.cleanup.calls.map((call) => call.argv)).toStrictEqual([
    ['docker', 'rmi', '-f', 'one:test', 'two:test'],
  ]);

  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it prints the indented log of a failed build in order and skips the body', async () => {
  const ctx = setupTest();

  const result = await ctx.runWith(async (io) => {
    io.printErr('before\n');

    await runAttachedOrExit(io, ['builder']);

    return 0;
  }, 3);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: 'FAIL the images did not build\n    before\n    step 1\n    \n    step 2\n',
    stderr: '',
  });

  expect(ctx.body).not.toHaveBeenCalled();
  expect(ctx.cleanup.calls).toHaveLength(1);
  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it reports a build that throws as a failed build', async () => {
  const ctx = setupTest();

  const result = await ctx.runWith(() => Promise.reject(new Error('no Dockerfile')));

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: 'FAIL the images did not build\n    Error: no Dockerfile\n',
    stderr: '',
  });
});

test('it removes the images and the folder and reports no failed build on a signal', async () => {
  const ctx = setupTest();

  const stopped = new HeldSignalError(130);

  await expect(ctx.runWith(() => Promise.reject(stopped))).rejects.toBe(stopped);

  expect(ctx.cleanup.calls).toHaveLength(1);
  expect(existsSync(ctx.scratch)).toBeTrue();
  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});
