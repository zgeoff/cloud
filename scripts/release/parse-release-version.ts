export interface ReleaseVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;

  // the identifiers after the hyphen of a prerelease, such as `rc.1` in `10.0.0-rc.1`
  readonly prerelease: string | undefined;
}

export function parseReleaseVersion(text: string): ReleaseVersion | undefined {
  const groups =
    /^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?:-(?<prerelease>[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*))?$/u.exec(
      text,
    )?.groups;

  if (groups === undefined) {
    return undefined;
  }

  return {
    major: Number(groups['major']),
    minor: Number(groups['minor']),
    patch: Number(groups['patch']),
    prerelease: groups['prerelease'],
  };
}
