// Checks the Onidel provider in provider/: `bun scripts/check-provider.ts`. oapi-codegen and the two
// linters are Go tools pinned in tools.mod, a modfile apart from go.mod, so the provider's own
// dependencies stay free of them.

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AttachedIO } from './run-attached-or-exit.ts';
import { runAttachedOrExit } from './run-attached-or-exit.ts';
import type { AttachedRunOptions } from './run-attached-process.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import { withExitCode } from './with-exit-code.ts';

export interface CheckProviderOptions extends AttachedIO {
  // the provider's folder
  readonly provider: string;
}

// Runs the generated Onidel client against a fresh generation, gofmt, go vet, golangci-lint
// (staticcheck and unused), deadcode with its test roots, and the race-enabled tests.
export function checkProvider(options: Readonly<CheckProviderOptions>): Promise<number> {
  return withExitCode(options.printErr, async () => {
    // a tree without the module has nothing to check
    if (!existsSync(join(options.provider, 'go.mod'))) {
      return 0;
    }

    const listed = await runAttachedOrExit(options, ['go', 'list', '-m', '-f', '{{.GoVersion}}'], {
      cwd: options.provider,
      captureStdout: true,
    });

    // CI's setup-go installs go.mod's go version, and another Go compresses the embedded spec in
    // onidelapi.gen.go to other bytes, so the checks run on that version whichever Go is installed
    const toolchain = `GOTOOLCHAIN=go${toTrimmed(listed.stdout)}`;

    const run = (argv: readonly string[], runOptions: Readonly<AttachedRunOptions> = {}) =>
      runAttachedOrExit(options, ['env', toolchain, ...argv], {
        cwd: options.provider,
        ...runOptions,
      });

    const client = join(options.provider, 'internal/onidelapi');

    const generated = await run(
      [
        'go',
        'tool',
        '-modfile=../../tools.mod',
        'oapi-codegen',
        '-config',
        'oapi-codegen.yaml',
        '../../spec/onidel.yaml',
      ],
      { cwd: client, captureStdout: true },
    );

    if (!(await probeSameBytes(join(client, 'onidelapi.gen.go'), generated.stdout))) {
      options.printErr(
        'internal/onidelapi/onidelapi.gen.go is stale: run go generate ./internal/onidelapi in provider/\n',
      );

      return 1;
    }

    const formatted = await run(['gofmt', '-l', '.'], { captureStdout: true });

    const unformatted = toTrimmed(formatted.stdout);

    if (unformatted !== '') {
      options.printErr(`gofmt would change:\n${unformatted}\n`);

      return 1;
    }

    await run(['go', 'vet', './...']);
    await run(['go', 'tool', '-modfile=tools.mod', 'golangci-lint', 'run', './...']);

    const searched = await run(['go', 'tool', '-modfile=tools.mod', 'deadcode', '-test', './...'], {
      captureStdout: true,
    });

    // deadcode exits 0 on findings, so any output fails the check
    const dead = toTrimmed(searched.stdout);

    if (dead !== '') {
      options.printErr(`deadcode found unreachable functions:\n${dead}\n`);

      return 1;
    }

    await run(['go', 'test', '-race', './...']);

    return 0;
  });
}

function toTrimmed(output: Buffer): string {
  return output.toString().replace(/\n+$/u, '');
}

async function probeSameBytes(path: string, bytes: Buffer): Promise<boolean> {
  if (!existsSync(path)) {
    return false;
  }

  const committed = await readFile(path);

  return committed.equals(bytes);
}

if (import.meta.main) {
  process.exitCode = await checkProvider({
    provider: join(import.meta.dir, '..', 'provider'),
    runAttached: runAttachedProcess,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
