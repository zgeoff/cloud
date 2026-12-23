import { impCLI } from './imp-cli.ts';
import type { RunOptions, Runner } from './run-process.ts';

// Runs each impz call in the form that the installed impz takes. Callers write the form of impz
// 9.0.0-rc.7. The release after it renames commands and refuses --json, because it always prints
// JSON. Every other program's call passes through unchanged.
export function makeImpzRunner(run: Runner): Runner {
  let known: boolean | undefined;

  const checkRenamed = async (options: Readonly<RunOptions>): Promise<boolean> => {
    if (known !== undefined) {
      return known;
    }

    // only the release that renames the commands has `create`
    const { stdin: _stdin, timeoutMs: _timeoutMs, ...probeOptions } = options;

    const help = await run([impCLI, 'create', '--help'], probeOptions);

    // a probe that a signal stopped says nothing of the CLI, and a cleanup still calls it
    if (!help.timedOut && help.exitCode < 128) {
      known = help.exitCode === 0;
    }

    return help.exitCode === 0;
  };

  return async (argv, options = {}) => {
    const [program, ...args] = argv;

    if (program !== impCLI) {
      return run(argv, options);
    }

    const renamed = await checkRenamed(options);

    const installedArgv = renamed ? [impCLI, ...renameArgs(args)] : argv;

    return run(installedArgv, options);
  };
}

// The commands that impz 9.0.0-rc.7 names otherwise than the release after it.
const renamedCommands: Readonly<Record<string, string>> = {
  ls: 'list',
  new: 'create',
  rm: 'remove',
};

function renameArgs(args: readonly string[]): readonly string[] {
  const [command = '', ...rest] = args;

  // what follows these names a path or a command in the guest, which can hold any word
  if (command === 'exec' || command === 'cp') {
    return args;
  }

  const operands = rest.filter((arg) => arg !== '--json');

  if (command === 'image') {
    const [verb = '', ...others] = operands;

    return ['images', renamedCommands[verb] ?? verb, ...others];
  }

  return [renamedCommands[command] ?? command, ...operands];
}
