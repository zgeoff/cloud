// Writes the boxxy image's build context: `bun scripts/write-boxxy-image-context.ts <dir>`. The
// server runs on Bun from source, because its evaluator and the agent SDK each start a child process
// from a file in node_modules.

import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { ExitError } from './exit-error.ts';
import { loadAgentImagePins } from './load-agent-image-pins.ts';
import { runAttachedOrExit } from './run-attached-or-exit.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import type { ImageContextOptions } from './types.ts';
import { withExitCode } from './with-exit-code.ts';
import { withHeldSignals } from './with-held-signals.ts';

export function writeBoxxyImageContext(options: Readonly<ImageContextOptions>): Promise<number> {
  return withExitCode(options.printErr, async () => {
    const [directory = ''] = options.args;

    if (options.args.length !== 1 || directory === '') {
      options.printErr('usage: write-boxxy-image-context.ts <dir>\n');

      return 2;
    }

    const context = resolve(options.repo, directory);

    await writeServer(options, join(context, 'server'));

    await copyFiles(
      options.repo,
      [
        'images/agent/noslop/package.json',
        'images/agent/noslop/bun.lock',
        'images/agent/noslop/bunfig.toml',
      ],
      join(context, 'noslop'),
    );

    await runInstall(options, join(context, 'noslop'));
    await writeCodex(options, context);
    await copyFiles(options.repo, ['images/boxxy/Dockerfile', 'images/boxxy/noslop.sh'], context);

    return 0;
  });
}

// Writes the server install, deploy/boxxy without its tests, with its production node_modules.
async function writeServer(options: Readonly<ImageContextOptions>, server: string): Promise<void> {
  await copyFiles(
    options.repo,
    [
      'deploy/boxxy/server.ts',
      'deploy/boxxy/package.json',
      'deploy/boxxy/bun.lock',
      'deploy/boxxy/bunfig.toml',
    ],
    server,
  );

  const sources = await readdir(join(options.repo, 'deploy/boxxy/src'));

  await copyFiles(
    options.repo,
    sources
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map((name) => `deploy/boxxy/src/${name}`),
    join(server, 'src'),
  );

  await runInstall(options, server);

  // the base links glibc, so the agent SDK's musl build of Claude Code never runs
  const store = join(server, 'node_modules/.bun');
  const packages = existsSync(store) ? await readdir(store) : [];

  const musl = packages.filter((name) =>
    name.startsWith('@anthropic-ai+claude-agent-sdk-linux-x64-musl@'),
  );

  await Promise.all(musl.map((name) => rm(join(store, name), { recursive: true, force: true })));
}

async function copyFiles(repo: string, paths: readonly string[], directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });

  await Promise.all(
    paths.map((path) => copyFile(join(repo, path), join(directory, basename(path)))),
  );
}

async function runInstall(options: Readonly<ImageContextOptions>, cwd: string): Promise<void> {
  // the install's report is dropped, and its errors print
  await runAttachedOrExit(
    options,
    ['bun', 'install', '--frozen-lockfile', '--production', '--ignore-scripts'],
    { cwd, captureStdout: true },
  );
}

// Writes Codex's linux package, at the version and sha256 that the agent image pins.
async function writeCodex(options: Readonly<ImageContextOptions>, context: string): Promise<void> {
  const pins = await loadAgentImagePins(join(options.repo, 'images/agent/Dockerfile'));

  const version = pins['CODEX_VERSION'] ?? '';
  const sha256 = pins['CODEX_SHA256'] ?? '';

  if (version === '' || sha256 === '') {
    throw new ExitError(
      1,
      'write-boxxy-image-context: images/agent/Dockerfile pins no CODEX_VERSION or CODEX_SHA256',
    );
  }

  const tarball = join(context, 'codex.tar.gz');
  const codex = join(context, 'codex');

  await mkdir(codex, { recursive: true });

  await runAttachedOrExit(options, [
    'curl',
    '-fsSL',
    '--retry',
    '3',
    '-o',
    tarball,
    `https://github.com/openai/codex/releases/download/rust-v${version}/codex-package-x86_64-unknown-linux-musl.tar.gz`,
  ]);

  await runAttachedOrExit(options, ['sha256sum', '-c', '-'], {
    stdin: Buffer.from(`${sha256}  ${tarball}\n`),
    captureStdout: true,
  });

  await runAttachedOrExit(options, ['tar', '-xzf', tarball, '-C', codex, '--no-same-owner']);
  await rm(tarball);
}

if (import.meta.main) {
  process.exitCode = await withHeldSignals(runAttachedProcess, (runAttached) =>
    writeBoxxyImageContext({
      args: process.argv.slice(2),
      repo: join(import.meta.dir, '..'),
      tempDirectory: tmpdir(),
      runAttached,
      printOut: (text) => {
        process.stdout.write(text);
      },
      printErr: (text) => {
        process.stderr.write(text);
      },
    }),
  );
}
