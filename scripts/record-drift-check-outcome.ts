// Root records each drift check run as textfile metrics for the HostDrift* rules, after every run,
// because the dynamic user can't write the textfile folder (nixos/modules/drift-check.nix). It
// imports nothing outside Bun: it runs from the drift check's store tree.

import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DriftCheckOutcome } from './drift-check-outcome.ts';
import { parseDriftCheckOutcome } from './drift-check-outcome.ts';
import { formatError } from './format-error.ts';

export interface RecordDriftCheckOutcomeOptions {
  readonly outcomeRecordFile: string;
  readonly textfileDirectory: string;

  // a folder only root can write, on the textfile folder's file system
  readonly stagingDirectory: string;
  readonly nowSeconds: number;
  readonly printErr: (text: string) => void;
}

export async function recordDriftCheckOutcome(
  options: Readonly<RecordDriftCheckOutcomeOptions>,
): Promise<number> {
  const written = await readOutcomeText(options.outcomeRecordFile);

  const outcome = parseDriftCheckOutcome(written);

  // written where only root can write, then moved into the textfile folder in one rename
  const staged = join(options.stagingDirectory, '.drift_check.prom');

  try {
    await writeFile(staged, toDriftCheckMetrics(outcome, options.nowSeconds));
    await chmod(staged, 0o644);
    await rename(staged, join(options.textfileDirectory, 'drift_check.prom'));
  } catch (error) {
    await rm(staged, { force: true });

    options.printErr(
      `record-drift-check-outcome: writing the record failed: ${formatError(error)}\n`,
    );

    return 1;
  }

  await rm(options.outcomeRecordFile, { force: true });

  options.printErr(`record-drift-check-outcome: recorded ${outcome}\n`);

  return 0;
}

// a missing or unreadable file reads as no outcome, which counts as failed
async function readOutcomeText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
}

export function toDriftCheckMetrics(outcome: DriftCheckOutcome, nowSeconds: number): string {
  return [
    '# HELP drift_check_last_run_timestamp_seconds When the scheduled drift check last ended.',
    '# TYPE drift_check_last_run_timestamp_seconds gauge',
    `drift_check_last_run_timestamp_seconds ${nowSeconds}`,
    '# HELP drift_check_drift_found Whether the last drift check found drift in prod.',
    '# TYPE drift_check_drift_found gauge',
    `drift_check_drift_found ${outcome === 'drift' ? 1 : 0}`,
    '# HELP drift_check_failed Whether the last drift check failed before it could tell.',
    '# TYPE drift_check_failed gauge',
    `drift_check_failed ${outcome === 'failed' ? 1 : 0}`,
    '',
  ].join('\n');
}

if (import.meta.main) {
  process.exitCode = await recordDriftCheckOutcome({
    outcomeRecordFile: process.env['OUTCOME_RECORD_FILE'] ?? '',
    textfileDirectory: process.env['TEXTFILE_DIR'] ?? '',
    stagingDirectory: process.env['STAGING_DIR'] ?? '',
    nowSeconds: Math.floor(Date.now() / 1000),
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
