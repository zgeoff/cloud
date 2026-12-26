import { collectPinValues } from './collect-pin-values.ts';
import type { PinValues } from './collect-pin-values.ts';
import { parsePinTable } from './parse-pin-table.ts';
import { pinTableFile } from './pin-table-file.ts';
import type { ReleaseRecord } from './release-registry.ts';
import { releaseRegistry } from './release-registry.ts';
import { selectPinRecords } from './select-pin-records.ts';

export function planPinTable(
  records: readonly ReleaseRecord[],
  files: Readonly<Record<string, string>>,
): string | Error {
  const text = files[pinTableFile];
  const table = text === undefined ? {} : parsePinTable(text);

  if (table instanceof Error) {
    return table;
  }

  const takenRecords = text === undefined ? releaseRegistry : records;
  const selected = selectPinRecords(takenRecords, files);
  const taken = collectTakenValues(selected, files);

  if (taken instanceof Error) {
    return taken;
  }

  if (selected === takenRecords) {
    return renderTable({ ...table, ...taken });
  }

  // An activation branch cut before the CLI cleanup can still carry the old package row.
  const {
    'nixie-web': _web,
    'nixie-backup': _backup,
    'nixie-contract': _contract,
    'nixie-pulumi-k8s': _kit,
    ...rest
  } = table;

  const commit = table['nixie']?.['commit'];

  if (commit === undefined || !/^[a-f0-9]{40}$/u.test(commit)) {
    return new Error('set nixie.commit from the selected v2 release before writing the table');
  }

  const seed = table['nixie'];
  const service = taken['nixie'];

  if (seed?.['version'] !== service?.['version'] || seed?.['digest'] !== service?.['digest']) {
    return new Error('seed nixie version, digest and commit together from the selected release');
  }

  return renderTable({ ...rest, ...taken, nixie: { ...taken['nixie'], commit } });
}

function collectTakenValues(
  records: readonly ReleaseRecord[],
  files: Readonly<Record<string, string>>,
): PinValues | Error {
  const entries: Record<string, PinValues[string]> = {};

  for (const record of records) {
    const values = collectPinValues(record, files);

    if (values instanceof Error) {
      return values;
    }

    Object.assign(entries, values);
  }

  return entries;
}

function renderTable(entries: PinValues) {
  const ids = releaseRegistry.flatMap((record) => record.pins.map((pin) => pin.id));
  const others = Object.keys(entries).filter((id) => !ids.includes(id));

  const ordered = [...ids, ...others].flatMap((id) =>
    entries[id] === undefined ? [] : [[id, entries[id]] as const],
  );

  return `${JSON.stringify(Object.fromEntries(ordered), null, 2)}\n`;
}
