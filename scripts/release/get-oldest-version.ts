import { isNewerVersion } from './is-newer-version.ts';
import { parseReleaseVersion } from './parse-release-version.ts';

// the older of two release versions; an unreadable version loses to the first
export function getOldestVersion(left: string, right: string): string {
  const first = parseReleaseVersion(left);
  const second = parseReleaseVersion(right);

  return first !== undefined && second !== undefined && isNewerVersion(first, second)
    ? right
    : left;
}
