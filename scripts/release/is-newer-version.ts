import type { ReleaseVersion } from './parse-release-version.ts';

// orders versions as semver does: a prerelease comes before its release
export function isNewerVersion(candidate: ReleaseVersion, base: ReleaseVersion): boolean {
  if (candidate.major !== base.major) {
    return candidate.major > base.major;
  }

  if (candidate.minor !== base.minor) {
    return candidate.minor > base.minor;
  }

  if (candidate.patch !== base.patch) {
    return candidate.patch > base.patch;
  }

  if (candidate.prerelease === undefined || base.prerelease === undefined) {
    return candidate.prerelease === undefined && base.prerelease !== undefined;
  }

  return comparePrereleases(candidate.prerelease, base.prerelease) > 0;
}

function comparePrereleases(left: string, right: string): number {
  const lefts = left.split('.');
  const rights = right.split('.');

  for (const [index, each] of lefts.entries()) {
    const other = rights[index];

    if (other === undefined) {
      return 1;
    }

    const order = compareIdentifiers(each, other);

    if (order !== 0) {
      return order;
    }
  }

  return lefts.length - rights.length;
}

// a numeric identifier comes before an alphanumeric one, and numbers compare by value
function compareIdentifiers(left: string, right: string): number {
  const leftIsNumber = /^\d+$/u.test(left);
  const rightIsNumber = /^\d+$/u.test(right);

  if (leftIsNumber && rightIsNumber) {
    return Number(left) - Number(right);
  }

  if (leftIsNumber !== rightIsNumber) {
    return leftIsNumber ? -1 : 1;
  }

  if (left === right) {
    return 0;
  }

  return left > right ? 1 : -1;
}
