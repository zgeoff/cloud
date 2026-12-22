// Runs knip over the repo. knip gives jiti the working directory as a file path, and jiti looks for
// tsconfig.json from its parent, so in a worktree inside another checkout knip reads that
// checkout's tsconfig. Starting knip one real folder down makes the search start at the repo root.

import { dirname, join } from 'node:path';
import type { AttachedRunner } from './run-attached-process.ts';
import { runAttachedProcess } from './run-attached-process.ts';

export interface RunKnipOptions {
  // the arguments knip gets after its --directory
  readonly args: readonly string[];

  // the real path of the repo's scripts folder
  readonly scriptsDir: string;
  readonly runAttached: AttachedRunner;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

export async function runKnip(options: Readonly<RunKnipOptions>): Promise<number> {
  const root = dirname(options.scriptsDir);

  const result = await options.runAttached(
    [join(root, 'node_modules/.bin/knip'), '--directory', root, ...options.args],
    { cwd: options.scriptsDir },
  );

  options.printOut(result.stdout.toString());
  options.printErr(result.stderr.toString());

  return result.exitCode;
}

if (import.meta.main) {
  process.exitCode = await runKnip({
    args: process.argv.slice(2),
    scriptsDir: import.meta.dir,
    runAttached: runAttachedProcess,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
