// The outcome file that the scheduled drift check writes as its dynamic user and that root reads to
// record textfile metrics. Both sides import this module, so the format has one copy. It imports
// nothing outside Bun: both run from the drift check's store tree, which has no node_modules.

import { rename, writeFile } from 'node:fs/promises';

export type DriftCheckOutcome = 'none' | 'drift' | 'failed';

const outcomes: readonly DriftCheckOutcome[] = ['none', 'drift', 'failed'];

// Writes the outcome through a rename, so root never reads half a file.
export async function writeDriftCheckOutcome(
  path: string,
  outcome: DriftCheckOutcome,
): Promise<void> {
  const partial = `${path}.partial`;

  await writeFile(partial, `${outcome}\n`);
  await rename(partial, path);
}

// A run that wrote no outcome, such as one killed before its end, or one that root can't read,
// counts as failed.
export function parseDriftCheckOutcome(text: string | undefined): DriftCheckOutcome {
  const line = text?.split('\n')[0];

  return outcomes.find((outcome) => outcome === line) ?? 'failed';
}
