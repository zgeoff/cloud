import type { StubHandler } from './build-stub-runner.ts';

// Stands in for op 2.40.0's `op run --no-masking --env-file=<file> -- env -0`, which resolves each
// reference into env's environment (www.1password.dev/cli/reference/commands/run, 2026-12-26), and
// env prints each NAME=value ending in a NUL. It answers no other call.
export function buildStubOpRunEnv(
  envFile: string,
  values: Readonly<Record<string, string>>,
): StubHandler {
  const argv = ['op', 'run', '--no-masking', `--env-file=${envFile}`, '--', 'env', '-0'];

  const stdout = Object.entries({ PATH: '/usr/bin:/bin', ...values })
    .map(([name, value]) => `${name}=${value}\0`)
    .join('');

  return (call) => (call.argv.join('\0') === argv.join('\0') ? { stdout } : undefined);
}
