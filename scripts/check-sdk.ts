// Checks that the committed Onidel SDK is what the provider generates. CI installs the Pulumi CLI at
// infra's @pulumi/pulumi pin; a local CLI at another version gets a warning, because its codegen can
// differ from CI's.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findJSONField } from './find-json-field.ts';
import type { AttachedRunner } from './run-attached-process.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import type { Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';

export interface CheckSDKOptions {
  readonly repo: string;

  // runs the git listing, whose output it reads
  readonly run: Runner;

  // runs pulumi, sdk:gen and the diff, whose output streams
  readonly runAttached: AttachedRunner;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

export async function checkSDK(options: Readonly<CheckSDKOptions>): Promise<number> {
  const inRepo = { cwd: options.repo };

  const manifestText = await readFile(join(options.repo, 'infra', 'package.json'), 'utf8');

  const manifest: unknown = JSON.parse(manifestText);
  const pin = findJSONField(findJSONField(manifest, 'dependencies'), '@pulumi/pulumi');
  const want = `v${typeof pin === 'string' ? pin : 'null'}`;

  const version = await options.runAttached(['pulumi', 'version'], {
    ...inRepo,
    captureStdout: true,
  });

  options.printErr(version.stderr.toString());

  if (version.exitCode !== 0) {
    return version.exitCode;
  }

  const have = version.stdout.toString().replace(/\n+$/u, '');

  if (have !== want) {
    options.printErr(`warning: Pulumi CLI ${have}, but CI generates the SDK with ${want}\n`);
  }

  const generated = await runShown(options, ['bun', 'run', 'sdk:gen']);

  if (generated !== 0) {
    return generated;
  }

  const diffed = await runShown(options, [
    'git',
    'diff',
    '--exit-code',
    'HEAD',
    '--',
    'sdk/onidel',
  ]);

  if (diffed !== 0) {
    options.printErr('sdk/onidel is stale: commit the regenerated SDK\n');

    return 1;
  }

  return runUntrackedCheck(options);
}

async function runShown(options: Readonly<CheckSDKOptions>, argv: readonly string[]) {
  const result = await options.runAttached(argv, { cwd: options.repo });

  options.printOut(result.stdout.toString());
  options.printErr(result.stderr.toString());

  return result.exitCode;
}

async function runUntrackedCheck(options: Readonly<CheckSDKOptions>) {
  const listed = await options.run(
    ['git', 'ls-files', '--others', '--exclude-standard', '--', 'sdk/onidel'],
    { cwd: options.repo },
  );

  options.printErr(listed.stderr.toString());

  if (listed.exitCode !== 0) {
    return listed.exitCode;
  }

  const untracked = listed.stdout.toString().replace(/\n+$/u, '');

  if (untracked === '') {
    return 0;
  }

  options.printErr(`sdk:gen wrote files git does not track:\n${untracked}\n`);

  return 1;
}

if (import.meta.main) {
  process.exitCode = await checkSDK({
    repo: join(import.meta.dir, '..'),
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
