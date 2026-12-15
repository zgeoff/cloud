import { findPinMatch } from './find-pin-match.ts';
import { getOldestVersion } from './get-oldest-version.ts';
import type { Pin, PinLine, PinPart, ReleaseRecord } from './release-registry.ts';

export function findPinnedVersions(
  record: ReleaseRecord,
  files: Readonly<Record<string, string>>,
): readonly string[] | Error {
  const versions: string[] = [];

  for (const pin of record.pins) {
    const lines = pin.lines.filter((each) =>
      Object.values(each.parts).some((part) => part.kind === 'version'),
    );

    // a pin that repairs a mismatch reads every version line and reports the oldest
    const wanted = pin.repairsMismatch === true ? lines : lines.slice(0, 1);
    const found = collectLineVersions(pin, wanted, files);

    if (found instanceof Error) {
      return found;
    }

    versions.push(found.reduce((left, right) => getOldestVersion(left, right)));
  }

  return versions;
}

function collectLineVersions(
  pin: Pin,
  lines: readonly PinLine[],
  files: Readonly<Record<string, string>>,
): string[] | Error {
  if (lines.length === 0) {
    return new Error(`${pin.id} has no version part`);
  }

  const found: string[] = [];

  for (const line of lines) {
    const group = Object.entries(line.parts).find(
      (entry: readonly [string, PinPart]) => entry[1].kind === 'version',
    )?.[0];

    const match = findPinMatch(files, line);

    if (match instanceof Error) {
      return match;
    }

    found.push(match.groups[group ?? ''] ?? '');
  }

  return found;
}
