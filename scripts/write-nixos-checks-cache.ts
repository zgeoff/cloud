// Writes the NixOS checks' local binary cache to <dir> after a build, for the next run's build:
// `bun scripts/write-nixos-checks-cache.ts <derivations> <restored> <dir>`. It imports nothing outside
// Bun, because the nixos-checks job installs no packages.

import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findJSONField } from './find-json-field.ts';
import { probeFilled } from './probe-filled.ts';
import { readNixImage } from './read-nix-image.ts';
import type { AttachedIO } from './run-attached-or-exit.ts';
import { runAttachedOrExit } from './run-attached-or-exit.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import { withExitCode } from './with-exit-code.ts';

export interface WriteNixOSChecksCacheOptions extends AttachedIO {
  readonly args: readonly string[];

  // the runner's GITHUB_OUTPUT file
  readonly githubOutput: string;

  // the file that pins NIX_IMAGE
  readonly nixImagePath: string;

  // NIX_STORE_VOLUME, the Docker volume that holds the checks' store, empty for the default
  readonly volume: string;

  // NIXOS_CHECKS_CACHE_MAX_MB, the cap that keeps one cache within the repository's Actions cache
  // storage, empty for the default
  readonly maxMB: string;
}

const defaultVolume = 'cloud-nixos-checks-store';
const defaultMaxMB = '3072';

// The cache holds each output of the derivations' build closure that cache.nixos.org did not sign,
// because the next run fetches the signed ones from there. <dir> takes the place of <restored>, since
// actions/cache matches a saved cache only to a restore of the same path.
export function writeNixOSChecksCache(
  options: Readonly<WriteNixOSChecksCacheOptions>,
): Promise<number> {
  return withExitCode(options.printErr, async () => {
    if (options.githubOutput === '') {
      options.printErr('write-nixos-checks-cache: GITHUB_OUTPUT: parameter null or not set\n');

      return 1;
    }

    const [derivationsPath = '', restored = '', directory = ''] = options.args;

    const isFilled = await probeFilled(derivationsPath);

    if (options.args.length !== 3 || !isFilled || existsSync(directory)) {
      options.printErr(
        'usage: write-nixos-checks-cache.ts <derivations> <restored> <dir>, a folder that does not exist yet\n',
      );

      return 2;
    }

    const image = await readNixImage(options.nixImagePath);

    const volume = options.volume === '' ? defaultVolume : options.volume;
    const store = ['-v', `${volume}:/nix`];

    const infos = await readClosure(options, [...store, image], derivationsPath);

    const paths = collectUnsignedPaths(infos);
    const pathsText = paths.map((path) => `${path}\n`).join('');

    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'paths'), pathsText);

    const isUnchanged = await probeSameText(join(restored, 'paths'), pathsText);

    if (isUnchanged) {
      await appendFile(options.githubOutput, 'saved=false\n');

      options.printOut('The cache holds the paths this build needed, so it was not saved again.\n');

      return 0;
    }

    await writeCache(options, { store, image, directory, pathsText }, buildStandIns(infos, paths));

    return runMove(options, { directory, restored, count: paths.length });
  });
}

interface PathInfo {
  readonly path: string;
  readonly narHash: string;
  readonly narSize: string;
  readonly references: readonly string[];
  readonly signatures: readonly string[];
}

const nixCommand = ['nix', '--extra-experimental-features', 'nix-command'];

async function readClosure(
  options: Readonly<WriteNixOSChecksCacheOptions>,
  container: readonly string[],
  derivationsPath: string,
): Promise<readonly PathInfo[]> {
  const derivations = await readFile(derivationsPath, 'utf8');

  const closure = await runAttachedOrExit(
    options,
    [
      'docker',
      'run',
      '--rm',
      ...container,
      'nix-store',
      '-qR',
      '--include-outputs',
      ...derivations.replace(/\n$/u, '').split('\n'),
    ],
    { captureStdout: true },
  );

  const outputs = closure.stdout
    .toString()
    .split('\n')
    .filter((path) => path !== '' && !path.endsWith('.drv'))
    .map((path) => `${path}\n`)
    .join('');

  const info = await runAttachedOrExit(
    options,
    ['docker', 'run', '--rm', '-i', ...container, ...nixCommand, 'path-info', '--json', '--stdin'],
    { captureStdout: true, stdin: Buffer.from(outputs) },
  );

  return parsePathInfos(info.stdout.toString());
}

// nix 2.35 prints an object keyed by path; earlier releases printed an array of objects
function parsePathInfos(text: string): readonly PathInfo[] {
  const parsed: unknown = JSON.parse(text);
  const keyed = typeof parsed === 'object' && parsed !== null ? parsed : {};

  const entries: readonly (readonly [unknown, unknown])[] = Array.isArray(parsed)
    ? parsed.map((value: unknown) => [findJSONField(value, 'path'), value])
    : Object.entries(keyed);

  return entries.map(([path, value]) => ({
    path: String(path),
    narHash: String(findJSONField(value, 'narHash')),
    narSize: String(findJSONField(value, 'narSize')),
    references: toStrings(findJSONField(value, 'references')),
    signatures: toStrings(findJSONField(value, 'signatures')),
  }));
}

function toStrings(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function collectUnsignedPaths(infos: readonly PathInfo[]): readonly string[] {
  return infos
    .filter((info) => !info.signatures.some((name) => name.startsWith('cache.nixos.org-1:')))
    .map((info) => info.path)
    .toSorted((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
}

async function probeSameText(path: string, text: string): Promise<boolean> {
  if (!existsSync(path)) {
    return false;
  }

  const held = await readFile(path, 'utf8');

  return held === text;
}

interface CacheCopy {
  readonly store: readonly string[];
  readonly image: string;
  readonly directory: string;
  readonly pathsText: string;
}

interface StandIn {
  readonly name: string;
  readonly text: string;
}

async function writeCache(
  options: Readonly<WriteNixOSChecksCacheOptions>,
  copy: Readonly<CacheCopy>,
  standIns: readonly StandIn[],
): Promise<void> {
  for (const standIn of standIns) {
    await writeFile(join(copy.directory, standIn.name), standIn.text);
  }

  const cache = await realpath(copy.directory);

  await runAttachedOrExit(
    options,
    [
      'docker',
      'run',
      '--rm',
      '-i',
      ...copy.store,
      '-v',
      `${cache}:/cache`,
      copy.image,
      ...nixCommand,
      'copy',
      '--no-recursive',
      '--stdin',
      '--to',
      'file:///cache?compression=zstd',
    ],
    { stdin: Buffer.from(copy.pathsText) },
  );

  for (const standIn of standIns) {
    await rm(join(copy.directory, standIn.name));
  }
}

const storeFolder = '/nix/store/';

// A binary cache refuses a path whose references it lacks, so each signed reference gets a narinfo
// for the copy and loses it after: the next run's nix substitutes those from cache.nixos.org.
function buildStandIns(
  infos: readonly PathInfo[],
  copiedPaths: readonly string[],
): readonly StandIn[] {
  const all = new Map(infos.map((info) => [info.path, info]));
  const copied = new Set(copiedPaths);
  const references = new Set(copiedPaths.flatMap((path) => all.get(path)?.references ?? []));

  return [...references].flatMap((path) => {
    const info = all.get(path);

    if (info === undefined || copied.has(path)) {
      return [];
    }

    const lines = [
      `StorePath: ${path}`,
      'URL: nar/none',
      'Compression: none',
      `NarHash: ${info.narHash}`,
      `NarSize: ${info.narSize}`,
      `References: ${info.references.map((reference) => toStoreName(reference)).join(' ')}`,
      '',
    ];

    return [{ name: `${toStoreName(path).slice(0, 32)}.narinfo`, text: lines.join('\n') }];
  });
}

function toStoreName(path: string): string {
  return path.startsWith(storeFolder) ? path.slice(storeFolder.length) : path;
}

interface CacheMove {
  readonly directory: string;
  readonly restored: string;
  readonly count: number;
}

async function runMove(
  options: Readonly<WriteNixOSChecksCacheOptions>,
  move: Readonly<CacheMove>,
): Promise<number> {
  const measured = await runAttachedOrExit(options, ['du', '-sm', move.directory], {
    captureStdout: true,
  });

  const sizeMB = measured.stdout.toString().split('\t')[0] ?? '';
  const maxMB = options.maxMB === '' ? defaultMaxMB : options.maxMB;

  if (Number(sizeMB) > Number(maxMB)) {
    await appendFile(options.githubOutput, 'saved=false\n');

    options.printOut(
      `The cache came to ${sizeMB} MB, over its cap of ${maxMB} MB, so it was not saved.\n`,
    );

    return 0;
  }

  await rm(move.restored, { recursive: true, force: true });
  await runAttachedOrExit(options, ['mv', move.directory, move.restored]);
  await appendFile(options.githubOutput, 'saved=true\n');

  options.printOut(`The cache holds ${move.count} paths in ${sizeMB} MB.\n`);

  return 0;
}

if (import.meta.main) {
  process.exitCode = await writeNixOSChecksCache({
    args: process.argv.slice(2),
    githubOutput: process.env['GITHUB_OUTPUT'] ?? '',
    nixImagePath: join(import.meta.dir, 'nix-image.sh'),
    volume: process.env['NIX_STORE_VOLUME'] ?? '',
    maxMB: process.env['NIXOS_CHECKS_CACHE_MAX_MB'] ?? '',
    runAttached: runAttachedProcess,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
