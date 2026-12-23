import { isNewerVersion } from './is-newer-version.ts';
import { parseReleaseVersion } from './parse-release-version.ts';
import type { ReleaseVersion } from './parse-release-version.ts';

export function findNewestRelease(
  tags: readonly string[],
  prefix: string,
  options: { readonly includePrereleases?: boolean | undefined } = {},
): string | undefined {
  let newest: { readonly text: string; readonly version: ReleaseVersion } | undefined;

  for (const tag of tags.filter((each) => each.startsWith(prefix))) {
    const text = tag.slice(prefix.length);
    const version = parseReleaseVersion(text);

    if (
      version !== undefined &&
      (version.prerelease === undefined || options.includePrereleases === true) &&
      (newest === undefined || isNewerVersion(version, newest.version))
    ) {
      newest = { text, version };
    }
  }

  return newest?.text;
}
