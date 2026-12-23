import { impCLI } from './imp-cli.ts';
import { makeImpzRenameCheck } from './make-impz-rename-check.ts';
import { renameImpzArgs } from './rename-impz-args.ts';
import type { Runner } from './run-process.ts';

// Runs each impz call in the form that the installed impz takes. Callers write the form of impz
// 9.0.0-rc.7. Every other program's call passes through unchanged.
export function makeImpzRunner(run: Runner): Runner {
  const checkRenamed = makeImpzRenameCheck();

  return async (argv, options = {}) => {
    const [program, ...args] = argv;

    // exec and cp keep their names, and the words after them can be a path or a command in the guest
    if (program !== impCLI || args[0] === 'exec' || args[0] === 'cp') {
      return run(argv, options);
    }

    const { stdin: _stdin, timeoutMs: _timeoutMs, ...helpOptions } = options;

    const renamed = await checkRenamed(() => run([impCLI, 'create', '--help'], helpOptions));

    const installedArgv = renamed ? [impCLI, ...renameImpzArgs(args)] : argv;

    return run(installedArgv, options);
  };
}
