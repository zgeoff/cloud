import { expect, mock, test } from 'bun:test';
import { runKnip } from './run-knip.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';

function setupTest() {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return {
    printOut,
    printErr,
    knip: async (args: readonly string[], answer: Readonly<StubAnswer>) => {
      const runner = buildStubRunner(() => answer);

      const exitCode = await runKnip({
        args,
        scriptsDir: '/srv/cloud/scripts',
        runAttached: runner.run,
        printOut,
        printErr,
      });

      return { exitCode, calls: runner.calls };
    },
  };
}

test('it runs knip on the repo root from the scripts folder and passes its failure through', async () => {
  const ctx = setupTest();

  const result = await ctx.knip(['--fix'], { exitCode: 1, stdout: 'Unused files (1)\n' });

  expect({
    exitCode: result.exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({ exitCode: 1, stdout: 'Unused files (1)\n', stderr: '' });

  expect(result.calls).toStrictEqual([
    {
      argv: ['/srv/cloud/node_modules/.bin/knip', '--directory', '/srv/cloud', '--fix'],
      stdin: '',
      options: { cwd: '/srv/cloud/scripts' },
    },
  ]);
});
