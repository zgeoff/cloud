import { expect, mock, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import type { StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { writeFilesImageContext } from './write-files-image-context.ts';

async function setupTest() {
  const directory = createTempDir('write-files-image-context-').path;
  const repo = join(directory, 'repo');
  const context = join(directory, 'made', 'context');

  await mkdir(join(repo, 'images/files'), { recursive: true });
  await writeFile(join(repo, 'images/files/Dockerfile'), 'FROM scratch\n');

  return {
    context,

    // the call that compiles the service
    compile: {
      argv: [
        'bun',
        'build',
        '--compile',
        '--minify',
        '--target=bun-linux-x64',
        'packages/files/main.ts',
        '--outfile',
        join(context, 'files'),
      ],
      cwd: repo,
    },
    writeContext: async (...handlers: readonly StubHandler[]) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();
      const runner = buildStubRunner(...handlers);

      const exitCode = await writeFilesImageContext({
        args: [context],
        repo,
        tempDirectory: directory,
        runAttached: runner.run,
        printOut,
        printErr,
      });

      return {
        output: {
          exitCode,
          stdout: printOut.mock.calls.flat().join(''),
          stderr: printErr.mock.calls.flat().join(''),
        },
        calls: runner.calls.map((call) => ({ argv: call.argv, cwd: call.options.cwd })),
      };
    },
  };
}

test('it compiles the service into the context and adds the dockerfile', async () => {
  const ctx = await setupTest();

  const result = await ctx.writeContext((call) =>
    call.argv.slice(0, 3).join(' ') === 'bun build --compile'
      ? { stdout: 'compile files\n' }
      : undefined,
  );

  expect(result).toStrictEqual({
    output: { exitCode: 0, stdout: 'compile files\n', stderr: '' },
    calls: [ctx.compile],
  });

  const dockerfile = await readFile(join(ctx.context, 'Dockerfile'), 'utf8');

  expect(dockerfile).toBe('FROM scratch\n');
});

test('it stops with the exit code of a failed compile and adds no dockerfile', async () => {
  const ctx = await setupTest();

  const result = await ctx.writeContext((call) =>
    call.argv.slice(0, 3).join(' ') === 'bun build --compile'
      ? { exitCode: 4, stderr: 'error: no main.ts\n' }
      : undefined,
  );

  expect(result).toStrictEqual({
    output: { exitCode: 4, stdout: '', stderr: 'error: no main.ts\n' },
    calls: [ctx.compile],
  });

  expect(existsSync(join(ctx.context, 'Dockerfile'))).toBeFalse();
});

test.each([
  { given: 'no folder', args: [] },
  { given: 'two folders', args: ['one', 'two'] },
  { given: 'an empty folder name', args: [''] },
])('it fails with its usage when given $given', async (row) => {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();
  const runner = buildStubRunner();

  const exitCode = await writeFilesImageContext({
    args: row.args,
    repo: createTempDir('write-files-image-context-').path,
    tempDirectory: '/nowhere',
    runAttached: runner.run,
    printOut,
    printErr,
  });

  expect({
    exitCode,
    stdout: printOut.mock.calls.flat().join(''),
    stderr: printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: write-files-image-context.ts <dir>\n',
  });

  expect(runner.calls).toStrictEqual([]);
});
