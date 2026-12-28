import { expect, mock, test } from 'bun:test';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import type { StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { writeBoxxyImageContext } from './write-boxxy-image-context.ts';

// A checkout with each file the context copies.
async function setupTest() {
  const directory = createTempDir('write-boxxy-image-context-').path;
  const repo = join(directory, 'repo');
  const context = join(directory, 'context');

  const files = [
    'deploy/boxxy/server.ts',
    'deploy/boxxy/package.json',
    'deploy/boxxy/bun.lock',
    'deploy/boxxy/bunfig.toml',
    'deploy/boxxy/src/serve.ts',
    'deploy/boxxy/src/serve.test.ts',
    'images/agent/noslop/package.json',
    'images/agent/noslop/bun.lock',
    'images/agent/noslop/bunfig.toml',
    'images/boxxy/Dockerfile',
    'images/boxxy/versions.env',
  ];

  for (const file of files) {
    await mkdir(dirname(join(repo, file)), { recursive: true });
    await writeFile(join(repo, file), `${file}\n`);
  }

  await writeFile(join(repo, 'images/boxxy/noslop.sh'), 'exec noslop\n', { mode: 0o755 });

  return {
    context,

    // the calls of the two installs
    installs: ['server', 'noslop'].map((name) => ({
      argv: ['bun', 'install', '--frozen-lockfile', '--production', '--ignore-scripts'],
      cwd: join(context, name),
    })),
    install: ((call) =>
      call.argv.join(' ') === 'bun install --frozen-lockfile --production --ignore-scripts'
        ? { stdout: '3 packages installed\n' }
        : undefined) satisfies StubHandler,
    writeContext: async (...handlers: readonly StubHandler[]) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();
      const runner = buildStubRunner(...handlers);

      const exitCode = await writeBoxxyImageContext({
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

test('it writes the server and noslop, and installs each', async () => {
  const ctx = await setupTest();
  const result = await ctx.writeContext(ctx.install);

  expect(result).toStrictEqual({
    output: { exitCode: 0, stdout: '', stderr: '' },
    calls: ctx.installs,
  });

  const written = readdirSync(ctx.context, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(ctx.context, join(entry.parentPath, entry.name)));

  expect(written.toSorted()).toStrictEqual([
    'Dockerfile',
    'noslop.sh',
    'noslop/bun.lock',
    'noslop/bunfig.toml',
    'noslop/package.json',
    'server/bun.lock',
    'server/bunfig.toml',
    'server/package.json',
    'server/server.ts',
    'server/src/serve.ts',
  ]);

  expect(statSync(join(ctx.context, 'noslop.sh')).mode & 0o111).not.toBe(0);
});

test('it stops at a failed install with its exit code and its error', async () => {
  const ctx = await setupTest();

  const result = await ctx.writeContext((call) =>
    call.argv.slice(0, 2).join(' ') === 'bun install'
      ? {
          exitCode: 1,
          stdout: 'bun install v1\n',
          stderr: 'error: lockfile had changes, but lockfile is frozen\n',
        }
      : undefined,
  );

  expect(result).toStrictEqual({
    output: {
      exitCode: 1,
      stdout: '',
      stderr: 'error: lockfile had changes, but lockfile is frozen\n',
    },
    calls: ctx.installs.slice(0, 1),
  });

  expect(existsSync(join(ctx.context, 'noslop'))).toBeFalse();
});

test('it fails with its usage when given no folder', async () => {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();
  const runner = buildStubRunner();

  const exitCode = await writeBoxxyImageContext({
    args: [],
    repo: '/nowhere',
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
    stderr: 'usage: write-boxxy-image-context.ts <dir>\n',
  });

  expect(runner.calls).toStrictEqual([]);
});

test('it fails with its usage when given an empty folder name', async () => {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();
  const runner = buildStubRunner();

  const exitCode = await writeBoxxyImageContext({
    args: [''],
    repo: createTempDir('write-boxxy-image-context-').path,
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
    stderr: 'usage: write-boxxy-image-context.ts <dir>\n',
  });

  expect(runner.calls).toStrictEqual([]);
});
