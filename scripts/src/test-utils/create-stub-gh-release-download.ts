import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StubAnswer, StubHandler } from './build-stub-runner.ts';

export interface StubGhReleaseDownloadOptions {
  readonly tag: string;
  readonly repo: string;

  // each asset's name and the file the download copies, in the order the -p flags name them
  readonly assets: Readonly<Record<string, string>>;
}

// Stands in for the gh that downloads a release's assets: `gh release download <tag> -R <repo>`,
// one `-p <asset>` per asset, then `-D <dir>`. It copies each asset into <dir>, and leaves a call
// of any other shape to the next handler.
export function createStubGhReleaseDownload(
  options: Readonly<StubGhReleaseDownloadOptions>,
): StubHandler {
  const expected = [
    'gh',
    'release',
    'download',
    options.tag,
    '-R',
    options.repo,
    ...Object.keys(options.assets).flatMap((name) => ['-p', name]),
    '-D',
  ];

  return (call) => {
    const isDownload = Bun.deepEquals(call.argv.slice(0, -1), expected);

    return isDownload ? writeAssets(options.assets, call.argv.at(-1) ?? '') : undefined;
  };
}

async function writeAssets(
  assets: Readonly<Record<string, string>>,
  directory: string,
): Promise<StubAnswer> {
  try {
    for (const [name, source] of Object.entries(assets)) {
      await copyFile(source, join(directory, name));
    }

    return {};
  } catch (error) {
    return { exitCode: 1, stderr: `${String(error)}\n` };
  }
}
