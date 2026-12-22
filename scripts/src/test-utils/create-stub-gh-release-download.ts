import { createStubBin } from '@zgeoff/testing/bin';
import type { StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubGhReleaseDownloadOptions {
  readonly tag: string;
  readonly repo: string;

  // each asset's name and the file the download copies, in the order the -p flags name them
  readonly assets: Readonly<Record<string, string>>;
}

// Stands in for the gh that downloads a release's assets: `gh release download <tag> -R <repo>`,
// one `-p <asset>` per asset, then `-D <dir>`. It copies each asset into <dir>. A call of any other
// shape ends with exit 97 and `unexpected: <argv>`. The script it writes needs cp on PATH.
export function createStubGhReleaseDownload(
  directory: string,
  options: StubGhReleaseDownloadOptions,
): StubBin {
  const names = Object.keys(options.assets);

  const expected = [
    'release',
    'download',
    options.tag,
    '-R',
    options.repo,
    ...names.flatMap((name) => ['-p', name]),
    '-D',
  ];

  const matches = expected.map((arg, index) => `[ "\${${index + 1}}" = ${toShellArg(arg)} ]`);

  const copies = Object.entries(options.assets).map(
    ([name, source]) => `cp ${toShellArg(source)} "$dir"/${toShellArg(name)}`,
  );

  return createStubBin(directory, 'gh', {
    script: [
      '#!/bin/bash',
      `if ! { [ "$#" = ${expected.length + 1} ] && ${matches.join(' && ')}; }; then`,
      '  echo "unexpected: $*" >&2',
      '  exit 97',
      'fi',
      'set -e',
      `dir="\${${expected.length + 1}}"`,
      ...copies,
      '',
    ].join('\n'),
  });
}
