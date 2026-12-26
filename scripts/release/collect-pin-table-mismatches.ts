import type { PinValues } from './collect-pin-values.ts';
import { findPinMatch } from './find-pin-match.ts';
import { parsePinTable } from './parse-pin-table.ts';
import { pinTableFile } from './pin-table-file.ts';
import type { ReleaseRecord } from './release-registry.ts';
import { releaseRegistry } from './release-registry.ts';
import { selectPinRecords } from './select-pin-records.ts';

export function collectPinTableMismatches(
  files: Readonly<Record<string, string>>,
): readonly string[] {
  const table = parsePinTableFile(files[pinTableFile]);

  if (typeof table === 'string') {
    return [table];
  }

  const records = selectPinRecords(releaseRegistry, files);

  const ids = new Set(records.flatMap((record) => record.pins.map((pin) => pin.id)));

  const extra = Object.keys(table)
    .filter((id) => !ids.has(id))
    .map((id) => `${pinTableFile} holds ${id}, which no registry record pins`);

  if (records !== releaseRegistry && !/^[a-f0-9]{40}$/u.test(table['nixie']?.['commit'] ?? '')) {
    extra.push(`${pinTableFile} lacks the selected nixie v2 commit`);
  }

  return [...collectLineMismatches(files, table, records), ...extra];
}

function parsePinTableFile(text: string | undefined): PinValues | string {
  if (text === undefined) {
    return `${pinTableFile} is missing`;
  }

  const table = parsePinTable(text);

  return table instanceof Error ? table.message : table;
}

function collectLineMismatches(
  files: Readonly<Record<string, string>>,
  table: PinValues,
  records: readonly ReleaseRecord[],
) {
  return records.flatMap((record) =>
    record.pins.flatMap((pin) => {
      const entry = table[pin.id];

      if (entry === undefined) {
        return [`${pinTableFile} lacks ${pin.id}`];
      }

      return pin.lines.flatMap((line) => {
        const match = findPinMatch(files, line);

        if (match instanceof Error) {
          return [match.message];
        }

        return Object.keys(match.groups)
          .filter((group) => entry[group] !== match.groups[group])
          .map(
            (group) =>
              `${pin.id}: ${line.file}:${match.index + 1} holds ${match.groups[group] ?? 'nothing'} for ${group}, but ${pinTableFile} holds ${entry[group] ?? 'nothing'}`,
          );
      });
    }),
  );
}
