import { isNewerVersion } from './is-newer-version.ts';
import { parseReleaseVersion } from './parse-release-version.ts';

// the newest final release: a prerelease, such as `9.0.0-rc`, never counts, so the release check
// moves no pin to one, and moves a pin at one once its release ships
export function findNewestRelease(tags: readonly string[], prefix: string): string | undefined {
  const versions = tags
    .filter((tag) => tag.startsWith(prefix))
    .map((tag) => tag.slice(prefix.length))
    .filter((each) => parseReleaseVersion(each)?.prerelease === undefined)
    .filter((each) => parseReleaseVersion(each) !== undefined);

  return versions.reduce<string | undefined>((newest, each) => {
    const candidate = parseReleaseVersion(each);
    const best = newest === undefined ? undefined : parseReleaseVersion(newest);

    return candidate !== undefined && (best === undefined || isNewerVersion(candidate, best))
      ? each
      : newest;
  }, undefined);
}
