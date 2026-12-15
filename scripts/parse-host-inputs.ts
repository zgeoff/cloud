// A file the flake reads only part of: a commit touches it when it adds or removes a line that the
// pattern matches.
export interface HostLineInput {
  readonly path: string;
  readonly pattern: string;
}

export interface HostInputs {
  readonly includes: readonly string[];
  readonly excludes: readonly string[];
  readonly lines: readonly HostLineInput[];
}

const excludePrefix = ':(exclude)';
const lineSeparator = ' =~ ';

export function parseHostInputs(text: string): HostInputs {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

  const pathspecs = lines.filter((line) => !line.includes(lineSeparator));

  return {
    includes: pathspecs.filter((line) => !line.startsWith(excludePrefix)),
    excludes: pathspecs
      .filter((line) => line.startsWith(excludePrefix))
      .map((line) => line.slice(excludePrefix.length)),
    lines: lines
      .filter((line) => line.includes(lineSeparator))
      .map((line) => {
        const at = line.indexOf(lineSeparator);

        return { path: line.slice(0, at), pattern: line.slice(at + lineSeparator.length) };
      }),
  };
}
