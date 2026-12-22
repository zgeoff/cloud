import { expect, mock, test } from 'bun:test';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildRealProgramHandler } from './src/test-utils/build-real-program-handler.ts';
import type { StubCall, StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { writeBoxxyImageContext } from './write-boxxy-image-context.ts';

// A checkout with each file the context copies, and a Codex package that the curl stand-in
// downloads.
async function setupTest() {
  const directory = createTempDir('write-boxxy-image-context-').path;
  const repo = join(directory, 'repo');
  const context = join(directory, 'context');
  const packed = join(directory, 'packed');
  const tarball = join(directory, 'package.tar.gz');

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
  await mkdir(join(packed, 'bin'), { recursive: true });
  await writeFile(join(packed, 'bin/codex'), 'codex for tests\n');

  await Bun.$`tar -czf ${tarball} -C ${packed} bin`.quiet();

  const bytes = await Bun.file(tarball).bytes();

  const musl = 'node_modules/.bun/@anthropic-ai+claude-agent-sdk-linux-x64-musl@1.0.0';

  // an install writes both builds of the agent SDK
  const runInstall = async (call: StubCall) => {
    await mkdir(join(call.options.cwd ?? '', musl), { recursive: true });
    await mkdir(join(call.options.cwd ?? '', musl.replace('-musl', '')), { recursive: true });

    return { stdout: '3 packages installed\n' };
  };

  const install: StubHandler = (call) =>
    call.argv.join(' ') === 'bun install --frozen-lockfile --production --ignore-scripts'
      ? runInstall(call)
      : undefined;

  const runDownload = async (call: StubCall) => {
    await Bun.write(call.argv[5] ?? '', bytes);

    return {};
  };

  const download: StubHandler = (call) =>
    call.argv.slice(0, 5).join(' ') === 'curl -fsSL --retry 3 -o' ? runDownload(call) : undefined;

  return {
    context,

    // the calls of the two installs, and of the download and check of codex
    installs: ['server', 'noslop'].map((name) => ({
      argv: ['bun', 'install', '--frozen-lockfile', '--production', '--ignore-scripts'],
      cwd: join(context, name),
    })),
    downloads: [
      {
        argv: [
          'curl',
          '-fsSL',
          '--retry',
          '3',
          '-o',
          join(context, 'codex.tar.gz'),
          'https://github.com/openai/codex/releases/download/rust-v1.2.3/codex-package-x86_64-unknown-linux-musl.tar.gz',
        ],
        cwd: undefined,
      },
      { argv: ['sha256sum', '-c', '-'], cwd: undefined },
    ],
    install,
    download,
    real: buildRealProgramHandler(['sha256sum', 'tar']),
    sha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
    writePins: async (text: string) => {
      await mkdir(join(repo, 'images/agent'), { recursive: true });
      await writeFile(join(repo, 'images/agent/Dockerfile'), text);
    },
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

test('it writes the server, noslop and the checked codex package in order', async () => {
  const ctx = await setupTest();

  await ctx.writePins(`ARG CODEX_VERSION=1.2.3\nARG CODEX_SHA256=${ctx.sha256}\n`);

  const result = await ctx.writeContext(ctx.install, ctx.download, ctx.real);

  expect(result).toStrictEqual({
    output: { exitCode: 0, stdout: '', stderr: '' },
    calls: [
      ...ctx.installs,
      ...ctx.downloads,
      {
        argv: [
          'tar',
          '-xzf',
          join(ctx.context, 'codex.tar.gz'),
          '-C',
          join(ctx.context, 'codex'),
          '--no-same-owner',
        ],
        cwd: undefined,
      },
    ],
  });

  const written = readdirSync(ctx.context, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(ctx.context, join(entry.parentPath, entry.name)));

  expect(written.toSorted()).toStrictEqual([
    'Dockerfile',
    'codex/bin/codex',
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

  expect(readdirSync(join(ctx.context, 'server/node_modules/.bun'))).toStrictEqual([
    '@anthropic-ai+claude-agent-sdk-linux-x64@1.0.0',
  ]);
});

test('it unpacks nothing when the codex package differs from its pin', async () => {
  const ctx = await setupTest();

  await ctx.writePins(`ARG CODEX_VERSION=1.2.3\nARG CODEX_SHA256=${'2'.repeat(64)}\n`);

  const result = await ctx.writeContext(ctx.install, ctx.download, ctx.real);

  expect(result).toStrictEqual({
    output: { exitCode: 1, stdout: '', stderr: expect.toInclude('did NOT match') },
    calls: [...ctx.installs, ...ctx.downloads],
  });

  expect(readdirSync(join(ctx.context, 'codex'))).toStrictEqual([]);
});

test('it stops before the download when the agent image pins no codex', async () => {
  const ctx = await setupTest();

  await ctx.writePins('ARG CODEX_VERSION=1.2.3\n');

  const result = await ctx.writeContext(ctx.install, ctx.download, ctx.real);

  expect(result).toStrictEqual({
    output: {
      exitCode: 1,
      stdout: '',
      stderr:
        'write-boxxy-image-context: images/agent/Dockerfile pins no CODEX_VERSION or CODEX_SHA256\n',
    },
    calls: ctx.installs,
  });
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
