export interface RequireNixieCheckOptions {
  // the outcome of the apply job's step Check nixie with its doctor
  readonly doctorOutcome: string;
  readonly printOut: (text: string) => void;
}

// The deploy-check job's verdict on the doctor that the apply job runs with continue-on-error, so a
// failed check fails that job and not the apply. The job installs no packages, so this file imports
// nothing outside Node and Bun.
export function requireNixieCheck(options: Readonly<RequireNixieCheckOptions>): number {
  if (options.doctorOutcome !== 'success') {
    options.printOut(
      `::error::nixie's production check ended '${options.doctorOutcome}'; the apply job's step Check nixie with its doctor logs why\n`,
    );

    return 1;
  }

  options.printOut("nixie's production check passed\n");

  return 0;
}

if (import.meta.main) {
  process.exitCode = requireNixieCheck({
    doctorOutcome: process.env['NIXIE_DOCTOR_CHECK'] ?? '',
    printOut: (text) => {
      process.stdout.write(text);
    },
  });
}
