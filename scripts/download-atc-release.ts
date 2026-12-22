// Downloads the pinned atc gateway binary into a build context:
//
//   bun scripts/download-atc-release.ts <context-dir>

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadRelease } from './download-release.ts';
import type { AttachedIO } from './run-attached-or-exit.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import { withExitCode } from './with-exit-code.ts';
import { withHeldSignals } from './with-held-signals.ts';

export interface DownloadATCReleaseOptions extends AttachedIO {
  readonly args: readonly string[];

  // the versions.env that pins the release
  readonly pinsPath: string;

  // the folder that holds the download's folder
  readonly tempDirectory: string;
}

export function downloadATCRelease(options: Readonly<DownloadATCReleaseOptions>): Promise<number> {
  return withExitCode(options.printErr, async () => {
    const [context = ''] = options.args;

    if (context === '') {
      options.printErr('download-atc-release: 1: usage: download-atc-release.ts <context-dir>\n');

      return 1;
    }

    await downloadRelease({
      ...options,
      pins: {
        release: 'ATC_RELEASE',
        asset: 'ATC_ASSET',
        sha256: 'ATC_ASSET_SHA256',
      },
      repository: 'zgeoff/atc',
      context,
      binary: 'atc-gateway',
    });

    return 0;
  });
}

if (import.meta.main) {
  process.exitCode = await withHeldSignals(runAttachedProcess, (runAttached) =>
    downloadATCRelease({
      args: process.argv.slice(2),
      pinsPath: join(import.meta.dir, '..', 'images/atc-gateway/versions.env'),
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
