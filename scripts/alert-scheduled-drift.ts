// It imports nothing outside Bun: the host's drift check runs it from a store tree without
// node_modules.

import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';

export interface AlertScheduledDriftOptions {
  readonly args: readonly string[];
  readonly run: StreamedRunner;

  // the check's outcome, empty when the run never reached the check
  readonly outcome: string;

  // where to read the run's log
  readonly runRef: string;

  readonly webhookURL: string;
  readonly printErr: (text: string) => void;
}

// Posts the alert to Discord. curl reads the webhook from its config on stdin, because a command line
// shows in the process list.
export async function alertScheduledDrift(
  options: Readonly<AlertScheduledDriftOptions>,
): Promise<number> {
  if (options.args.length > 0) {
    options.printErr('usage: alert-scheduled-drift.ts\n');

    return 2;
  }

  const inputs = { RUN_REF: options.runRef, ALERT_WEBHOOK_URL: options.webhookURL };
  const missing = Object.entries(inputs).find(([, value]) => value === '');

  if (missing !== undefined) {
    options.printErr(`alert-scheduled-drift: ${missing[0]} is empty\n`);

    return 1;
  }

  const what = options.outcome === 'drift' ? 'found drift in prod' : 'failed';
  const content = `The scheduled drift check ${what}: ${options.runRef}`;

  const posted = await options.run(
    [
      'curl',
      '-fsS',
      '--config',
      '-',
      '-H',
      'Content-Type: application/json',
      '--data',
      JSON.stringify({ content }),
    ],
    { stdin: Buffer.from(`url = "${options.webhookURL}"\n`), printErr: options.printErr },
  );

  return posted.exitCode;
}

if (import.meta.main) {
  process.exitCode = await alertScheduledDrift({
    args: process.argv.slice(2),
    run: runStreamedProcess,
    outcome: process.env['OUTCOME'] ?? '',
    runRef: process.env['RUN_REF'] ?? '',
    webhookURL: process.env['ALERT_WEBHOOK_URL'] ?? '',
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
