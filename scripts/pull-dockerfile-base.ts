// Pulls the base that a Dockerfile's first FROM line names through scripts/pull-image.sh, which
// retries a failed pull, before a `docker build` that would pull it once. Run it as
// `bun scripts/pull-dockerfile-base.ts <Dockerfile>`.

import { readFile } from 'node:fs/promises';
import { buildPullImageArgv } from './build-pull-image-argv.ts';
import type { AttachedRunner } from './run-attached-process.ts';
import { runAttachedProcess } from './run-attached-process.ts';

export interface PullDockerfileBaseOptions {
  readonly args: readonly string[];

  // runs pull-image.sh, whose output streams
  readonly runAttached: AttachedRunner;
  readonly printErr: (text: string) => void;
}

// the same FROM form that check-image-pins.ts reads: any case, leading space and a --platform flag
const fromPattern = /^\s*from\s+(?:--platform=\S+\s+)?(?<image>\S+)/imu;

export async function pullDockerfileBase(
  options: Readonly<PullDockerfileBaseOptions>,
): Promise<number> {
  const [dockerfile, ...rest] = options.args;

  if (dockerfile === undefined || rest.length > 0) {
    options.printErr('usage: pull-dockerfile-base.ts <Dockerfile>\n');

    return 2;
  }

  const text = await readFile(dockerfile, 'utf8');

  const base = readDockerfileBase(text);

  if (base === null) {
    options.printErr(`pull-dockerfile-base: ${dockerfile} names no base image in a FROM line\n`);

    return 1;
  }

  const pulled = await options.runAttached(buildPullImageArgv(base));

  return pulled.exitCode;
}

// Returns the image that the first FROM line names, or null when no line names one.
export function readDockerfileBase(dockerfile: string): string | null {
  return fromPattern.exec(dockerfile)?.groups?.['image'] ?? null;
}

if (import.meta.main) {
  process.exitCode = await pullDockerfileBase({
    args: process.argv.slice(2),
    runAttached: runAttachedProcess,
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
