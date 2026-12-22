import { appendFile } from 'node:fs/promises';

export interface DecideProdOutcomeOptions {
  // the guard's verdict: apply or hold
  readonly verdict: string;
  readonly revision: string;

  // the runner's GITHUB_OUTPUT and GITHUB_STEP_SUMMARY files
  readonly outputPath: string;
  readonly summaryPath: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// The release job's outcome once the guard has read the plan. A held plan exits 0, so the job
// releases the prod lock and posts the alert before its last step fails the run. Any other verdict
// than apply or hold exits 1, so the job never applies a plan the guard did not judge.
export async function decideProdOutcome(
  options: Readonly<DecideProdOutcomeOptions>,
): Promise<number> {
  const missing = [
    { name: 'REVISION', value: options.revision },
    { name: 'GITHUB_OUTPUT', value: options.outputPath },
    { name: 'GITHUB_STEP_SUMMARY', value: options.summaryPath },
  ].find((variable) => variable.value === '');

  if (missing !== undefined) {
    options.printErr(`decide-prod-outcome: set ${missing.name}\n`);

    return 2;
  }

  if (options.verdict !== 'apply' && options.verdict !== 'hold') {
    options.printErr(
      `decide-prod-outcome: the guard gave no verdict to act on: '${options.verdict}'\n`,
    );

    return 1;
  }

  const outcome = options.verdict === 'apply' ? 'apply' : 'held';

  await appendFile(options.outputPath, `outcome=${outcome}\n`);

  if (outcome === 'held') {
    const line = `The guard held the apply. To apply this plan, apply revision ${options.revision} by hand: docs/runbooks/prod-apply.md#apply-by-hand.`;

    options.printOut(`::notice::${line}\n`);

    await appendFile(options.summaryPath, `${line}\n`);
  }

  return 0;
}

if (import.meta.main) {
  process.exitCode = await decideProdOutcome({
    verdict: process.env['VERDICT'] ?? '',
    revision: process.env['REVISION'] ?? '',
    outputPath: process.env['GITHUB_OUTPUT'] ?? '',
    summaryPath: process.env['GITHUB_STEP_SUMMARY'] ?? '',
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
