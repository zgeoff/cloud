// Pulls the base that a Dockerfile's first FROM line names through scripts/pull-image.sh, which
// retries a failed pull, before a `docker build` that would pull it once. Run it as
// `bun scripts/pull-dockerfile-base.ts <Dockerfile>`.

import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { buildPullImageArgv } from './build-pull-image-argv.ts';
import type { AttachedRunner } from './run-attached-process.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import { toPulledBase } from './to-pulled-base.ts';

export interface PullDockerfileBaseOptions {
  readonly args: readonly string[];
  readonly readTextFile: (path: string) => Promise<string>;

  // runs pull-image.sh, whose output streams
  readonly runAttached: AttachedRunner;
  readonly printErr: (text: string) => void;
}

export async function pullDockerfileBase(
  options: Readonly<PullDockerfileBaseOptions>,
): Promise<number> {
  const dockerfile = parseDockerfileArg(options.args);

  if (dockerfile === undefined) {
    options.printErr('usage: pull-dockerfile-base.ts <Dockerfile>\n');

    return 2;
  }

  const text = await options.readTextFile(dockerfile);

  const base = toPulledBase(dockerfile, text);

  if ('refusal' in base) {
    options.printErr(`pull-dockerfile-base: ${base.refusal}\n`);

    return 1;
  }

  const pulled = await options.runAttached(buildPullImageArgv(base.image));

  return pulled.exitCode;
}

function parseDockerfileArg(args: readonly string[]): string | undefined {
  try {
    const parsed = parseArgs({
      args: [...args],
      options: {},
      strict: true,
      allowPositionals: true,
    });

    return parsed.positionals.length === 1 ? parsed.positionals[0] : undefined;
  } catch {
    return undefined;
  }
}

if (import.meta.main) {
  process.exitCode = await pullDockerfileBase({
    args: process.argv.slice(2),
    readTextFile: (path) => readFile(path, 'utf8'),
    runAttached: runAttachedProcess,
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
