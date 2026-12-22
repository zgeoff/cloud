// Regenerates the Onidel SDK from the provider binary, pins its @pulumi/pulumi to infra's, and
// builds it, so infra/ typechecks against its .d.ts files. It imports nothing outside Bun, because
// it is what installs the SDK's packages.

import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findJSONField } from './find-json-field.ts';
import type { AttachedRunner } from './run-attached-process.ts';
import { runAttachedProcess } from './run-attached-process.ts';

export interface GenSDKOptions {
  readonly repo: string;
  readonly runAttached: AttachedRunner;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

export async function genSDK(options: Readonly<GenSDKOptions>): Promise<number> {
  const sdk = join(options.repo, 'sdk', 'onidel');
  const scratch = join(options.repo, 'sdk', '.gen');

  const built = await runStep(options, ['bun', 'run', 'provider:build']);

  if (built !== 0) {
    return built;
  }

  await rm(sdk, { recursive: true, force: true });
  await rm(scratch, { recursive: true, force: true });

  const generated = await runStep(options, [
    'pulumi',
    'package',
    'gen-sdk',
    './provider/bin/pulumi-resource-onidel',
    '--language',
    'nodejs',
    '--out',
    'sdk/.gen',
  ]);

  if (generated !== 0) {
    return generated;
  }

  await rename(join(scratch, 'nodejs'), sdk);
  await rm(scratch, { recursive: true, force: true });
  await writeSDKManifest(options.repo, join(sdk, 'package.json'));

  const installed = await runStep(options, ['bun', 'install']);

  return installed === 0 ? runStep(options, ['bun', 'run', 'sdk:build']) : installed;
}

async function runStep(options: Readonly<GenSDKOptions>, argv: readonly string[]) {
  const result = await options.runAttached(argv, { cwd: options.repo });

  options.printOut(result.stdout.toString());
  options.printErr(result.stderr.toString());

  return result.exitCode;
}

// points the SDK's package at its build and at infra's pin
async function writeSDKManifest(repo: string, path: string) {
  const infra = await readManifest(join(repo, 'infra', 'package.json'));
  const manifest = await readManifest(path);

  // a missing pin writes "null", which bun install refuses
  const pin = findJSONField(findJSONField(infra, 'dependencies'), '@pulumi/pulumi') ?? 'null';
  const dependencies = findJSONField(manifest, 'dependencies');

  const rewritten = {
    ...toObject(manifest),
    main: 'bin/index.js',
    types: 'bin/index.d.ts',
    dependencies: { ...toObject(dependencies), '@pulumi/pulumi': pin },
  };

  await writeFile(`${path}.tmp`, `${JSON.stringify(rewritten, null, 2)}\n`);
  await rename(`${path}.tmp`, path);
}

async function readManifest(path: string): Promise<unknown> {
  const text = await readFile(path, 'utf8');

  return JSON.parse(text);
}

function toObject(value: unknown): object {
  return typeof value === 'object' && value !== null ? value : {};
}

if (import.meta.main) {
  process.exitCode = await genSDK({
    repo: join(import.meta.dir, '..'),
    runAttached: runAttachedProcess,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
