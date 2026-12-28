import { dirname, join } from 'node:path';

export interface NixFile {
  readonly path: string;
  readonly text: string;
}

const relativePathPattern = /(?:\.\.\/)+[\w.\-/]*[\w-]/gu;

// the repo-relative paths that the flake's files name beyond nixos/, such as `../../packages/git-mirror`,
// with each comment cut, because a comment can name a path that only the checks read
export function collectFlakeOutsidePaths(files: readonly NixFile[]): readonly string[] {
  const paths = files.flatMap((file) =>
    (file.text.replaceAll(/#.*$/gmu, '').match(relativePathPattern) ?? []).map((token) =>
      join(dirname(file.path), token),
    ),
  );

  return [...new Set(paths.filter((path) => !path.startsWith('nixos/')))].toSorted();
}
