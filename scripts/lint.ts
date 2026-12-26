// Lints the repo's nix or py files with tools from the nixpkgs that nixos/flake.lock pins, in the
// pinned Nix image, so CI and lefthook run the same versions: `bun scripts/lint.ts nix|py`. It runs
// every tool of the kind, then exits 1 when any of them failed.

import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { buildPullNixImageArgv } from './build-pull-nix-image-argv.ts';
import type { AttachedRunner } from './run-attached-process.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import type { Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';

export interface LintOptions {
  readonly args: readonly string[];

  // the checkout to lint
  readonly repo: string;

  // the file that pins NIX_IMAGE
  readonly nixImagePath: string;

  // LINT_STORE_VOLUME, the Docker volume that keeps the Nix store between runs, empty for the default
  readonly volume: string;

  // runs git, whose output it reads
  readonly run: Runner;

  // runs the linters, whose output streams
  readonly runAttached: AttachedRunner;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

const usage = 'usage: lint.ts nix|py\n';

interface Kind {
  readonly pathspec: string;

  // each command starts with the nixpkgs package that holds it
  readonly commands: readonly (readonly string[])[];
}

const tools: Readonly<Record<string, Kind>> = {
  nix: {
    pathspec: ':(glob)nixos/**/*.nix',
    commands: [
      ['nixfmt', '--check'],
      ['deadnix', '--fail'],
    ],
  },
  py: {
    pathspec: ':(glob)**/*.py',
    commands: [
      ['ruff', 'check', '--no-cache'],
      ['ruff', 'format', '--check', '--no-cache'],
    ],
  },
};

export async function lint(options: Readonly<LintOptions>): Promise<number> {
  const [kind = ''] = options.args;

  if (options.args.length !== 1 || !Object.hasOwn(tools, kind)) {
    options.printErr(usage);

    return 2;
  }

  const image = await readNixImage(options.nixImagePath);

  if (image === undefined) {
    options.printErr('lint.ts: scripts/nix-image.sh pins no NIX_IMAGE\n');

    return 1;
  }

  const files = await readListedFiles(options, tools[kind]?.pathspec ?? '');

  if (files.length === 0) {
    options.printErr(`lint.ts: no ${kind} files to lint\n`);

    return 1;
  }

  const pulled = await pullNixImage(options, image);

  if (pulled !== 0) {
    return pulled;
  }

  let failed = 0;

  for (const command of tools[kind]?.commands ?? []) {
    const exitCode = await runTool(options, image, command, files);

    failed = exitCode === 0 ? failed : 1;
  }

  return failed;
}

async function readNixImage(path: string): Promise<string | undefined> {
  const pins = await readFile(path, 'utf8');

  return /^NIX_IMAGE='(?<image>[^']+)'$/mu.exec(pins)?.groups?.['image'];
}

// The files git lists for the pathspec, tracked or new and not ignored, so a new file is linted
// before it is committed, minus .claude/, which repo-sync owns, and any listed file that is gone.
async function readListedFiles(options: Readonly<LintOptions>, pathspec: string) {
  // a failed listing leaves no file, which fails the run
  const listed = await options.run(
    [
      'git',
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--deduplicate',
      '--',
      pathspec,
    ],
    { cwd: options.repo },
  );

  options.printErr(listed.stderr.toString());

  const names = listed.stdout
    .toString()
    .split('\0')
    .filter((name) => name !== '' && !name.startsWith('.claude/'));

  const present = await Promise.all(names.map((name) => probeFile(join(options.repo, name))));

  return names
    .filter((_, index) => present[index] === true)
    .toSorted((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
}

async function probeFile(path: string): Promise<boolean> {
  try {
    const stats = await stat(path);

    return stats.isFile();
  } catch {
    return false;
  }
}

// Before the first tool's container, so a pull that Docker Hub fails is tried again, where a
// `docker run` would fail with it.
async function pullNixImage(options: Readonly<LintOptions>, image: string): Promise<number> {
  const result = await options.runAttached(buildPullNixImageArgv(image), { cwd: options.repo });

  options.printOut(result.stdout.toString());
  options.printErr(result.stderr.toString());

  return result.exitCode;
}

async function runTool(
  options: Readonly<LintOptions>,
  image: string,
  command: readonly string[],
  files: readonly string[],
): Promise<number> {
  const volume = options.volume === '' ? 'cloud-lint-store' : options.volume;

  const result = await options.runAttached(
    [
      'docker',
      'run',
      '--rm',
      '-v',
      `${volume}:/nix`,
      '-v',
      `${options.repo}:/src:ro`,
      '-w',
      '/src',
      image,
      'nix',
      '--extra-experimental-features',
      'nix-command flakes',
      'shell',
      '--inputs-from',
      'path:/src/nixos',
      `nixpkgs#${command[0] ?? ''}`,
      '-c',
      ...command,
      ...files,
    ],
    { cwd: options.repo },
  );

  options.printOut(result.stdout.toString());
  options.printErr(result.stderr.toString());

  return result.exitCode;
}

if (import.meta.main) {
  process.exitCode = await lint({
    args: process.argv.slice(2),
    repo: join(import.meta.dir, '..'),
    nixImagePath: join(import.meta.dir, 'nix-image.sh'),
    volume: process.env['LINT_STORE_VOLUME'] ?? '',
    run: runProcess,
    runAttached: runAttachedProcess,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
