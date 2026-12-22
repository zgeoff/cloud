// Writes the files image's build context: `bun scripts/write-files-image-context.ts <dir>`. Run it
// after `bun install`, since the compile bundles the service's dependencies from node_modules.

import { copyFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runAttachedOrExit } from './run-attached-or-exit.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import type { ImageContextOptions } from './types.ts';
import { withExitCode } from './with-exit-code.ts';
import { withHeldSignals } from './with-held-signals.ts';

// The context holds the service compiled for linux-x64 to one binary, ./files, and the image's
// Dockerfile. The binary links glibc, which the distroless cc base holds.
export function writeFilesImageContext(options: Readonly<ImageContextOptions>): Promise<number> {
  return withExitCode(options.printErr, async () => {
    const [directory = ''] = options.args;

    if (options.args.length !== 1 || directory === '') {
      options.printErr('usage: write-files-image-context.ts <dir>\n');

      return 2;
    }

    const context = resolve(options.repo, directory);

    await mkdir(context, { recursive: true });

    await runAttachedOrExit(
      options,
      [
        'bun',
        'build',
        '--compile',
        '--minify',
        '--target=bun-linux-x64',
        'packages/files/main.ts',
        '--outfile',
        join(context, 'files'),
      ],
      { cwd: options.repo },
    );

    await copyFile(join(options.repo, 'images/files/Dockerfile'), join(context, 'Dockerfile'));

    return 0;
  });
}

if (import.meta.main) {
  process.exitCode = await withHeldSignals(runAttachedProcess, (runAttached) =>
    writeFilesImageContext({
      args: process.argv.slice(2),
      repo: join(import.meta.dir, '..'),
      tempDirectory: tmpdir(),
      runAttached,
      printOut: (text) => {
        process.stdout.write(text);
      },
      printErr: (text) => {
        process.stderr.write(text);
      },
    }),
  );
}
