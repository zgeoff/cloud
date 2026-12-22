import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { readVersionPin } from './read-version-pin.ts';
import type { AttachedIO } from './run-attached-or-exit.ts';
import { runAttachedOrExit } from './run-attached-or-exit.ts';

export interface DownloadReleaseOptions extends AttachedIO {
  // the versions.env that pins the release, and the names of its three pins there
  readonly pinsPath: string;
  readonly pins: { readonly release: string; readonly asset: string; readonly sha256: string };

  // the GitHub repository of the release
  readonly repository: string;

  // the build context, and the name the binary gets there
  readonly context: string;
  readonly binary: string;

  // the folder that holds the download's folder
  readonly tempDirectory: string;
}

// Downloads a pinned release asset into a build context, read-only and executable. It checks the
// asset twice first: against the release's SHA256SUMS and against the repo's own pin.
export async function downloadRelease(options: Readonly<DownloadReleaseOptions>): Promise<void> {
  const release = await readVersionPin(options.pinsPath, options.pins.release);
  const asset = await readVersionPin(options.pinsPath, options.pins.asset);
  const sha256 = await readVersionPin(options.pinsPath, options.pins.sha256);
  const work = await mkdtemp(join(options.tempDirectory, 'tmp.'));

  try {
    const downloaded = join(work, asset);

    await runAttachedOrExit(options, [
      'gh',
      'release',
      'download',
      release,
      '-R',
      options.repository,
      '-p',
      asset,
      '-p',
      'SHA256SUMS',
      '-D',
      work,
    ]);

    const sums = await readFile(join(work, 'SHA256SUMS'), 'utf8');

    // sha256sum refuses the empty list of a release that names no such asset
    const listed = sums
      .split('\n')
      .filter((line) => line.endsWith(` ${asset}`))
      .map((line) => `${line}\n`);

    await runAttachedOrExit(options, ['sha256sum', '-c', '-'], {
      cwd: work,
      stdin: Buffer.from(listed.join('')),
    });

    await runAttachedOrExit(options, ['sha256sum', '-c', '-'], {
      stdin: Buffer.from(`${sha256}  ${downloaded}\n`),
    });

    await mkdir(options.context, { recursive: true });

    await runAttachedOrExit(options, [
      'install',
      '-m',
      '0555',
      downloaded,
      join(options.context, options.binary),
    ]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
