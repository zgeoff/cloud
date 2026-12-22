export interface FailHeldProdApplyOptions {
  // the release job's outcome: apply or held
  readonly outcome: string;
  readonly revision: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// The release job's last step. It fails a held run, so its commit shows a red X and the run appears
// among the failed runs while prod is behind main.
export function failHeldProdApply(options: Readonly<FailHeldProdApplyOptions>): number {
  if (options.revision === '') {
    options.printErr('fail-held-prod-apply: set REVISION\n');

    return 2;
  }

  if (options.outcome === 'apply') {
    return 0;
  }

  if (options.outcome === 'held') {
    options.printOut(
      `::error::The guard held the apply of revision ${options.revision}, so prod is behind main. Follow docs/runbooks/prod-apply.md#answer-a-held-run.\n`,
    );

    return 1;
  }

  options.printErr(`fail-held-prod-apply: OUTCOME is '${options.outcome}', not apply or held\n`);

  return 2;
}

if (import.meta.main) {
  process.exitCode = failHeldProdApply({
    outcome: process.env['OUTCOME'] ?? '',
    revision: process.env['REVISION'] ?? '',
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
