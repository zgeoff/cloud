import type { StubHandler } from './build-stub-runner.ts';

// Stands in for op 2.40.0's `op run --no-masking --env-file=<file> -- bun --print <code>`, which
// resolves each reference into bun's environment (www.1password.dev/cli/reference/commands/run,
// 2026-12-26). bun then prints that environment as JSON; here it holds only the given values.
export function buildStubOpRunEnv(
  envFile: string,
  values: Readonly<Record<string, string>>,
): StubHandler {
  const argv = [
    'op',
    'run',
    '--no-masking',
    `--env-file=${envFile}`,
    '--',
    'bun',
    '--print',
    'JSON.stringify(process.env)',
  ];

  const stdout = `${JSON.stringify(values)}\n`;

  return (call) => (call.argv.join('\0') === argv.join('\0') ? { stdout } : undefined);
}
