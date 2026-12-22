import { appendFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toSettledResult } from '@zgeoff/std';
import { HeldSignalError } from './held-signal-error.ts';
import { makeLoggedRunner } from './make-logged-runner.ts';
import type { AttachedIO } from './run-attached-or-exit.ts';
import type { Runner } from './run-process.ts';
import { withExitCode } from './with-exit-code.ts';

export interface WithBuiltImagesOptions extends AttachedIO {
  // removes the images, and nobody reads its output
  readonly run: Runner;

  // the folder that holds the build's folder
  readonly tempDirectory: string;

  // every image the build or the body makes
  readonly images: readonly string[];

  // the line that a failed build prints above its log
  readonly failure: string;

  // builds the images from a context that it writes, with an IO whose output goes to the log
  readonly runBuild: (io: Readonly<AttachedIO>, context: string) => Promise<number>;
}

// Builds the images, runs the body on them, then removes them and the build's folder, whatever
// happened. A failed build prints its log on stdout and skips the body.
export async function withBuiltImages(
  options: Readonly<WithBuiltImagesOptions>,
  body: () => Promise<number>,
): Promise<number> {
  const work = await mkdtemp(join(options.tempDirectory, 'tmp.'));

  try {
    const logPath = join(work, 'build.log');

    await writeFile(logPath, '');

    const built = await runBuild(options, logPath, join(work, 'context'));

    if (built !== 0) {
      const log = await readFile(logPath, 'utf8');

      options.printOut(`${options.failure}\n${formatIndented(log)}`);

      return 1;
    }

    return await body();
  } finally {
    // a leftover image or folder never changes the outcome
    await options.run(['docker', 'rmi', '-f', ...options.images]);

    await toSettledResult(rm(work, { recursive: true, force: true }));
  }
}

async function runBuild(
  options: Readonly<WithBuiltImagesOptions>,
  logPath: string,
  context: string,
): Promise<number> {
  const writeLog = (text: string) => {
    appendFileSync(logPath, text);
  };

  const io = {
    runAttached: makeLoggedRunner(options.runAttached, logPath),
    printOut: writeLog,
    printErr: writeLog,
  };

  try {
    return await withExitCode(writeLog, () => options.runBuild(io, context));
  } catch (error) {
    if (error instanceof HeldSignalError) {
      throw error;
    }

    writeLog(`${String(error)}\n`);

    return 1;
  }
}

function formatIndented(text: string): string {
  return text.replaceAll(/^(?=[\s\S])/gmu, '    ');
}
