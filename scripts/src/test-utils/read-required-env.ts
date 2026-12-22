// The value of a variable that a suite's wrapper script sets; a run without it fails and names the
// script, so a suite never skips.
export function readRequiredEnv(name: string, script: string): string {
  const value = process.env[name];

  if (value === undefined || value === '') {
    throw new Error(`${name} is unset: run this through ${script}`);
  }

  return value;
}
