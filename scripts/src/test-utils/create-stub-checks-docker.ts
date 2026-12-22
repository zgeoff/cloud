import { existsSync, mkdirSync } from 'node:fs';
import { cp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findJSONField } from '../../find-json-field.ts';
import type { StubAnswer, StubCall, StubHandler } from './build-stub-runner.ts';

export interface StubChecksDockerOptions {
  // what `nix eval --raw` prints for the flake's check names
  readonly checks?: string;

  // each fails that nix call: it prints the text on stderr and exits 1
  readonly evalError?: string;
  readonly derivationError?: string;
  readonly buildError?: string;

  // where the first derivation call leaves a copy of the folder mounted at /src
  readonly sourceCopy?: string;

  // what `nix-store -qR` prints, one store path per line
  readonly closure?: string;

  // what `nix path-info --json` prints, whose references the copy checks
  readonly pathInfo?: string;
}

// Stands in for the docker that the NixOS checks' scripts run Nix in. Its nix calls exit 1 on
// failure, as nix 2.35.2 did in the pinned image (checked 2026-10-08, 10-15 and 10-28); the copy
// refuses a path whose reference the cache lacks, as that nix does.
export function createStubChecksDocker(
  options: Readonly<StubChecksDockerOptions> = {},
): StubHandler {
  const answerCall: StubHandler = (call) =>
    call.argv.slice(0, 2).join(' ') === 'docker run' ? answerRun(options, call) : undefined;

  return answerCall;
}

const checksAttribute = 'path:/src?dir=nixos#checks.x86_64-linux';

function answerRun(
  options: Readonly<StubChecksDockerOptions>,
  call: StubCall,
): ReturnType<StubHandler> {
  const line = call.argv.join(' ');

  if (line.includes(` eval --raw ${checksAttribute} --apply `)) {
    return buildNixAnswer(options.evalError, options.checks);
  }

  if (line.includes(' path-info --derivation ')) {
    return runDerivation(options, call);
  }

  if (line.includes(' build --no-link -L ')) {
    return buildNixAnswer(options.buildError, '');
  }

  if (line.includes(' nix-store -qR --include-outputs ')) {
    return { stdout: options.closure ?? '' };
  }

  if (line.endsWith(' path-info --json --stdin')) {
    return { stdout: options.pathInfo ?? '' };
  }

  return line.endsWith(' copy --no-recursive --stdin --to file:///cache?compression=zstd')
    ? runCopy(options, call)
    : undefined;
}

function buildNixAnswer(error: string | undefined, stdout: string | undefined): StubAnswer {
  return error === undefined ? { stdout: stdout ?? '' } : { exitCode: 1, stderr: `${error}\n` };
}

async function runDerivation(
  options: Readonly<StubChecksDockerOptions>,
  call: StubCall,
): Promise<StubAnswer> {
  // of several calls at once, only the one that makes the folder copies into it
  const isFirst = options.sourceCopy !== undefined && tryCreateFolder(options.sourceCopy);

  if (options.sourceCopy !== undefined && isFirst) {
    await cp(readMount(call, ':/src:ro'), options.sourceCopy, {
      recursive: true,
      verbatimSymlinks: true,
    });
  }

  const check = call.argv.at(-1)?.slice(checksAttribute.length + 1) ?? '';

  return buildNixAnswer(
    options.derivationError,
    `/nix/store/00000000000000000000000000000000-${check}.drv\n`,
  );
}

function tryCreateFolder(path: string): boolean {
  try {
    mkdirSync(path);

    return true;
  } catch (error) {
    if (existsSync(path)) {
      return false;
    }

    throw error;
  }
}

function readMount(call: StubCall, target: string): string {
  return call.argv.find((arg) => arg.endsWith(target))?.slice(0, -target.length) ?? '';
}

async function runCopy(
  options: Readonly<StubChecksDockerOptions>,
  call: StubCall,
): Promise<StubAnswer> {
  const cache = readMount(call, ':/cache');
  const infos: unknown = JSON.parse(options.pathInfo ?? '{}');
  const paths = call.stdin.split('\n').filter((path) => path !== '');

  for (const path of paths) {
    const references = findJSONField(findJSONField(infos, path), 'references');

    for (const reference of Array.isArray(references) ? references.map(String) : []) {
      const isHeld = await Bun.file(buildInfoPath(cache, reference)).exists();

      if (!paths.includes(reference) && !isHeld) {
        return {
          exitCode: 1,
          stderr: `error: cannot add '${path}' to the binary cache because the reference '${reference}' is not valid\n`,
        };
      }
    }
  }

  await writeFile(join(cache, 'nix-cache-info'), 'StoreDir: /nix/store\n');

  for (const path of paths) {
    await writeFile(buildInfoPath(cache, path), `StorePath: ${path}\n`);
  }

  return {};
}

function buildInfoPath(cache: string, storePath: string): string {
  const name = storePath.slice('/nix/store/'.length).split('-')[0] ?? '';

  return join(cache, `${name}.narinfo`);
}
