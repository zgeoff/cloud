import { isNewerVersion } from './is-newer-version.ts';
import { parseReleaseVersion } from './parse-release-version.ts';

// Nixie copies its store before migrating and loads the sandbox images at startup.
const mergingFlags = new Set(['sandbox-images-changed', 'migrations']);

export function planBumpLabels(
  version: string,
  pinned: readonly string[],
  flags: readonly string[],
  options: {
    readonly mergeZeroMinors?: boolean | undefined;
    readonly mergeMajors?: boolean | undefined;
    readonly mergeEveryRelease?: boolean | undefined;
  } = {},
): readonly string[] | Error {
  const target = parseReleaseVersion(version);
  const invalid = [version, ...pinned].find((each) => parseReleaseVersion(each) === undefined);

  if (target === undefined || invalid !== undefined) {
    return new Error(`not a release version: '${invalid ?? version}'`);
  }

  const steps = new Set(
    pinned
      .map((each) => parseReleaseVersion(each) ?? target)
      .filter((each) => isNewerVersion(target, each))
      .map((each) => pickStep(each.major !== target.major, each.minor !== target.minor)),
  );

  const update = (['major', 'minor', 'patch'] as const).find((step) => steps.has(step));

  if (update === undefined) {
    return new Error(`no pinned version is older than ${version}`);
  }

  // from 1.0 on, patch and minor updates merge on their own; a 0.x minor release is the breaking one
  const breaking =
    (update === 'major' && options.mergeMajors !== true) ||
    (update === 'minor' && target.major === 0 && options.mergeZeroMinors !== true);

  const review =
    (breaking && options.mergeEveryRelease !== true) ||
    flags.some((flag) => !mergingFlags.has(flag));

  return [`update:${update}`, ...flags, review ? 'needs-review' : 'auto-merge'];
}

function pickStep(majorDiffers: boolean, minorDiffers: boolean) {
  if (majorDiffers) {
    return 'major';
  }

  return minorDiffers ? 'minor' : 'patch';
}
