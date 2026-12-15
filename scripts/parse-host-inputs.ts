export interface HostInputs {
  readonly includes: readonly string[];
  readonly excludes: readonly string[];
}

const excludePrefix = ':(exclude)';

export function parseHostInputs(text: string): HostInputs {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

  return {
    includes: lines.filter((line) => !line.startsWith(excludePrefix)),
    excludes: lines
      .filter((line) => line.startsWith(excludePrefix))
      .map((line) => line.slice(excludePrefix.length)),
  };
}
