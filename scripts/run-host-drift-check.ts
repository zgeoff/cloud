// It imports nothing outside Bun: the host's drift check runs it from a store tree without
// node_modules.

import { constants } from 'node:fs';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DriftCheckOutcome } from './drift-check-outcome.ts';
import { writeDriftCheckOutcome } from './drift-check-outcome.ts';
import { ExitError } from './exit-error.ts';
import { formatError } from './format-error.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';

export interface RunHostDriftCheckOptions {
  readonly args: readonly string[];
  readonly run: StreamedRunner;

  // systemd's CREDENTIALS_DIRECTORY and INVOCATION_ID
  readonly credentialsDirectory: string;
  readonly invocationID: string;

  readonly runHost: string;
  readonly lockStatusFile: string;

  // where the run writes its outcome, which root records as textfile metrics
  // (record-drift-check-outcome.ts)
  readonly outcomeRecordFile: string;

  // writes the outcome to that file, so root never reads half a file
  readonly writeOutcome: (outcome: DriftCheckOutcome) => Promise<void>;

  // CHECK_TIMEOUT, in seconds, empty for the default
  readonly checkTimeout: string;

  // the folder that holds the folder of the check's outcome file
  readonly tempDirectory: string;

  // the bun that runs the check, and the check's file
  readonly bun: string;
  readonly checkScript: string;

  // the environment that the check gets beside its credentials
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// The check gets every credential. Every run whose inputs are set writes its outcome, and exits with the
// check's status. A credentials file from before the drift check stopped posting to Discord still
// holds ALERT_WEBHOOK_URL, which the run accepts and never passes on.
export async function runHostDriftCheck(
  options: Readonly<RunHostDriftCheckOptions>,
): Promise<number> {
  if (options.args.length > 0) {
    options.printErr('usage: run-host-drift-check.ts\n');

    return 2;
  }

  const inputs = {
    CREDENTIALS_DIRECTORY: options.credentialsDirectory,
    INVOCATION_ID: options.invocationID,
    RUN_HOST: options.runHost,
    LOCK_STATUS_FILE: options.lockStatusFile,
    OUTCOME_RECORD_FILE: options.outcomeRecordFile,
  };

  const missing = Object.entries(inputs).find(([, value]) => value === '');

  if (missing !== undefined) {
    options.printErr(`run-host-drift-check: set ${missing[0]}\n`);

    return 2;
  }

  const credentials = new Map<string, string>();

  const checked = await runCheckedRun(options, credentials);

  const outcome = toRecordedOutcome(checked);

  await writeOutcome(options, outcome);

  if (outcome === 'none') {
    options.printOut('run-host-drift-check: no drift\n');
  }

  return checked.exitCode;
}

interface CheckedRun {
  readonly exitCode: number;

  // what the check wrote, empty when the run never reached its end
  readonly outcome: string;
}

// Runs the check, and turns each way the run can fail before its end into the exit status and the
// outcome that the failed alert takes.
async function runCheckedRun(
  options: Readonly<RunHostDriftCheckOptions>,
  credentials: Map<string, string>,
): Promise<CheckedRun> {
  try {
    await readCredentials(options, credentials);
    await requireLock(options);

    return await runCheck(options, credentials);
  } catch (error) {
    if (error instanceof ExitError) {
      options.printErr(`run-host-drift-check: ${error.message}\n`);

      return { exitCode: error.exitCode, outcome: '' };
    }

    options.printErr(
      `run-host-drift-check: ${formatError(error)}\nrun-host-drift-check: the run failed (exit 1)\n`,
    );

    return { exitCode: 1, outcome: '' };
  }
}

const names = [
  'PULUMI_BACKEND_URL',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'PULUMI_CONFIG_PASSPHRASE',
  'CLOUDFLARE_API_TOKEN',
  'TAILSCALE_OAUTH_CLIENT_ID',
  'TAILSCALE_OAUTH_CLIENT_SECRET',
  'TAILSCALE_TAILNET',
];

const ignoredNames = new Set(['ALERT_WEBHOOK_URL']);

async function readCredentials(
  options: Readonly<RunHostDriftCheckOptions>,
  credentials: Map<string, string>,
): Promise<void> {
  const file = join(options.credentialsDirectory, 'drift-check');

  try {
    await access(file, constants.R_OK);
  } catch {
    throw new ExitError(1, `no credentials file at ${file}`);
  }

  const text = await readFile(file, 'utf8');

  // Bun refuses to start a program with a NUL in its environment, with an error that prints the
  // value, so a NUL goes here, as bash's read drops it
  const lines = text.replaceAll('\0', '').split('\n');

  for (const [index, line] of lines.entries()) {
    if (line === '') {
      continue;
    }

    const separator = line.indexOf('=');
    const name = line.slice(0, Math.max(separator, 0));

    if (ignoredNames.has(name)) {
      continue;
    }

    if (!names.includes(name)) {
      throw new ExitError(1, `line ${index + 1} of the credentials file holds no known name`);
    }

    credentials.set(name, line.slice(separator + 1));
  }

  const missing = names.filter((name) => (credentials.get(name) ?? '') === '');

  if (missing.length > 0) {
    throw new ExitError(1, `the credentials file has no ${missing.join(' ')}`);
  }
}

async function requireLock(options: Readonly<RunHostDriftCheckOptions>): Promise<void> {
  const status = await readTrimmed(options.lockStatusFile);

  if (status === '0') {
    return;
  }

  if (status === '75') {
    throw new ExitError(1, 'a release job run held the prod lock past the wait');
  }

  if (status === '') {
    throw new ExitError(1, 'the run never took the prod lock');
  }

  throw new ExitError(1, `taking the prod lock failed (exit ${status})`);
}

// the file's text without its last line breaks, empty when it can't be read
async function readTrimmed(path: string): Promise<string> {
  try {
    const text = await readFile(path, 'utf8');

    return text.replace(/\n+$/u, '');
  } catch {
    return '';
  }
}

async function runCheck(
  options: Readonly<RunHostDriftCheckOptions>,
  credentials: ReadonlyMap<string, string>,
): Promise<CheckedRun> {
  const work = await mkdtemp(join(options.tempDirectory, 'drift-check-'));

  try {
    const outcomeFile = join(work, 'outcome');
    const given = Object.fromEntries(credentials);

    // timeout ends a check however it hangs, so the check is a program of its own
    const result = await options.run(
      [
        'timeout',
        options.checkTimeout || '2700',
        options.bun,
        '--no-install',
        options.checkScript,
        '--suppress-outputs',
      ],
      {
        env: { ...options.env, ...given, AWS_REGION: 'auto', OUTCOME_FILE: outcomeFile },
        printOut: options.printOut,
        printErr: options.printErr,
      },
    );

    const outcome = await readTrimmed(outcomeFile);

    return { exitCode: result.exitCode, outcome };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export function toRecordedOutcome(checked: CheckedRun): DriftCheckOutcome {
  if (checked.exitCode === 0) {
    return 'none';
  }

  return checked.outcome === 'drift' ? 'drift' : 'failed';
}

// A write that fails leaves root to record the run as failed.
async function writeOutcome(
  options: Readonly<RunHostDriftCheckOptions>,
  outcome: DriftCheckOutcome,
): Promise<void> {
  try {
    await options.writeOutcome(outcome);
  } catch (error) {
    options.printErr(`run-host-drift-check: writing the outcome failed: ${formatError(error)}\n`);

    return;
  }

  options.printErr(`run-host-drift-check: recorded the outcome ${outcome}\n`);
}

if (import.meta.main) {
  process.exitCode = await runHostDriftCheck({
    args: process.argv.slice(2),
    run: runStreamedProcess,
    credentialsDirectory: process.env['CREDENTIALS_DIRECTORY'] ?? '',
    invocationID: process.env['INVOCATION_ID'] ?? '',
    runHost: process.env['RUN_HOST'] ?? '',
    lockStatusFile: process.env['LOCK_STATUS_FILE'] ?? '',
    outcomeRecordFile: process.env['OUTCOME_RECORD_FILE'] ?? '',
    writeOutcome: (outcome) =>
      writeDriftCheckOutcome(process.env['OUTCOME_RECORD_FILE'] ?? '', outcome),
    checkTimeout: process.env['CHECK_TIMEOUT'] ?? '',
    tempDirectory: tmpdir(),
    bun: process.execPath,
    checkScript: join(import.meta.dir, 'check-scheduled-drift.ts'),
    env: process.env,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
