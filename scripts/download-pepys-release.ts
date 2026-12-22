// Downloads the pinned pepys host binary into a build context:
//
//   bun scripts/download-pepys-release.ts <context-dir>

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadRelease } from './download-release.ts';
import type { AttachedIO } from './run-attached-or-exit.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import { withExitCode } from './with-exit-code.ts';
import { withHeldSignals } from './with-held-signals.ts';

export interface DownloadPepysReleaseOptions extends AttachedIO {
  readonly args: readonly string[];

  // the versions.env that pins the release
  readonly pinsPath: string;

  // the folder that holds the download's folder
  readonly tempDirectory: string;
}

export function downloadPepysRelease(
  options: Readonly<DownloadPepysReleaseOptions>,
): Promise<number> {
  return withExitCode(options.printErr, async () => {
    const [context = ''] = options.args;

    if (context === '') {
      options.printErr(
        'download-pepys-release: 1: usage: download-pepys-release.ts <context-dir>\n',
      );

      return 1;
    }

    await downloadRelease({
      ...options,
      pins: {
        release: 'PEPYS_RELEASE',
        asset: 'PEPYS_HOST_ASSET',
        sha256: 'PEPYS_HOST_ASSET_SHA256',
      },
      repository: 'zgeoff/pepys',
      context,
      binary: 'pepys-host',
    });

    return 0;
  });
}

if (import.meta.main) {
  process.exitCode = await withHeldSignals(runAttachedProcess, (runAttached) =>
    downloadPepysRelease({
      args: process.argv.slice(2),
      pinsPath: join(import.meta.dir, '..', 'images/pepys/versions.env'),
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
