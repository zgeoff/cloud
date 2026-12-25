import { toPipedStdinArgv } from '../../to-piped-stdin-argv.ts';

// the command a call runs, and whether it gets its stdin through a pipe
export function readPipedArgv(argv: readonly string[]): {
  readonly argv: readonly string[];
  readonly piped: boolean;
} {
  const wrapper = toPipedStdinArgv([]);
  const piped = wrapper.every((part, index) => argv[index] === part);

  return { argv: piped ? argv.slice(wrapper.length) : argv, piped };
}
