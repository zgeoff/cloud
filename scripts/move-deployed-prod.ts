import { appendFile } from 'node:fs/promises';
import type { Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';

export interface MoveDeployedProdOptions {
  readonly run: Runner;

  // the command line's arguments: the revision the tag moves to
  readonly args: readonly string[];
  readonly repository: string;

  // the runner's GITHUB_STEP_SUMMARY file
  readonly summaryPath: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// Moves the deployed/prod tag through GitHub's refs API with force=false, so GitHub refuses a move
// that is not forward along the tag's history. gh reads its token from GH_TOKEN.
export async function moveDeployedProd(
  options: Readonly<MoveDeployedProdOptions>,
): Promise<number> {
  const [revision = ''] = options.args;

  if (options.args.length !== 1 || revision === '') {
    options.printErr('usage: move-deployed-prod.ts <revision>\n');

    return 2;
  }

  const missing = [
    { name: 'GITHUB_REPOSITORY', value: options.repository },
    { name: 'GITHUB_STEP_SUMMARY', value: options.summaryPath },
  ].find((variable) => variable.value === '');

  if (missing !== undefined) {
    options.printErr(`move-deployed-prod: ${missing.name}: parameter null or not set\n`);

    return 1;
  }

  const moved = await options.run([
    'gh',
    'api',
    '--method',
    'PATCH',
    `repos/${options.repository}/git/refs/tags/deployed/prod`,
    '-f',
    `sha=${revision}`,
    '-F',
    'force=false',
  ]);

  options.printErr(moved.stderr.toString());

  if (moved.exitCode !== 0) {
    return moved.exitCode;
  }

  const line = `deployed/prod moved to ${revision}.\n`;

  options.printOut(line);

  await appendFile(options.summaryPath, line);

  return 0;
}

if (import.meta.main) {
  process.exitCode = await moveDeployedProd({
    run: runProcess,
    args: process.argv.slice(2),
    repository: process.env['GITHUB_REPOSITORY'] ?? '',
    summaryPath: process.env['GITHUB_STEP_SUMMARY'] ?? '',
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
