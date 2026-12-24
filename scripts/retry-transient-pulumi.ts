// It imports nothing outside Bun: the host's drift check runs it from a store tree without
// node_modules.

import { access, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { formatError } from './format-error.ts';
import type { StreamedRunner } from './run-streamed-process.ts';
import { runStreamedProcess } from './run-streamed-process.ts';
import type { ScriptClock } from './system-clock.ts';
import { systemClock } from './system-clock.ts';

export interface RetryTransientPulumiOptions {
  readonly args: readonly string[];
  readonly run: StreamedRunner;
  readonly clock: Pick<ScriptClock, 'sleep'>;

  // RETRY_ATTEMPTS and RETRY_DELAY, each empty for its default
  readonly retryAttempts: string;
  readonly retryDelay: string;
  readonly printOut: (text: string) => void;
  readonly printErr: (text: string) => void;
}

// Runs a Pulumi command that changes no resource, and runs it again after an error that a later try
// can pass. The apply never runs through it, because a second apply is not the same as the first.
export async function retryTransientPulumi(
  options: Readonly<RetryTransientPulumiOptions>,
): Promise<number> {
  const parsed = parseArgs(options.args);
  const attempts = options.retryAttempts || '3';
  const delay = options.retryDelay || '60';

  if (parsed === undefined || !/^[1-9]\d*$/u.test(attempts) || !/^\d+$/u.test(delay)) {
    options.printErr('usage: retry-transient-pulumi.ts [-C <dir>] [--out <file>] <command…>\n');

    return 2;
  }

  try {
    // a missing directory fails here: a spawn in it would report the program as not installed
    await access(parsed.directory);

    for (let attempt = 1; ; attempt += 1) {
      const tried = await runTry(options, parsed);

      if (tried.exitCode === 0 || attempt >= Number(attempts) || !isTransient(tried.log)) {
        return tried.exitCode;
      }

      options.printErr(
        `retry-transient-pulumi: try ${attempt} of ${attempts} failed (exit ${tried.exitCode}) on an error a later try can pass; trying again in ${delay}s\n`,
      );

      await options.clock.sleep(Number(delay) * 1000);
    }
  } catch (error) {
    options.printErr(`retry-transient-pulumi: ${formatError(error)}\n`);

    return 1;
  }
}

interface ParsedArgs {
  readonly directory: string;

  // the file that takes each try's stdout, empty when it passes through with stderr
  readonly out: string;
  readonly command: readonly string[];
}

// undefined when they break the usage
function parseArgs(args: readonly string[]): ParsedArgs | undefined {
  let directory = '.';
  let out = '';
  let rest = args;

  while (rest[0] === '-C' || rest[0] === '--out') {
    const [option, value = ''] = rest;

    if (value === '') {
      return undefined;
    }

    if (option === '-C') {
      directory = value;
    } else {
      out = value;
    }

    rest = rest.slice(2);
  }

  return rest.length === 0 ? undefined : { directory, out, command: rest };
}

async function runTry(
  options: Readonly<RetryTransientPulumiOptions>,
  parsed: Readonly<ParsedArgs>,
): Promise<{ exitCode: number; log: string }> {
  const cwd = parsed.directory;

  if (parsed.out === '') {
    const merged = await options.run(parsed.command, {
      cwd,
      mergeStderr: true,
      printOut: options.printOut,
    });

    return { exitCode: merged.exitCode, log: merged.stdout.toString() };
  }

  // a relative file is one in the command's directory
  const out = resolve(cwd, parsed.out);

  // emptied before the command starts, so a file that can't be written fails the try at once
  await writeFile(out, '');

  const result = await options.run(parsed.command, { cwd, printErr: options.printErr });

  await writeFile(out, result.stdout);

  return {
    exitCode: result.exitCode,
    log: Buffer.concat([result.stderr, result.stdout]).toString(),
  };
}

// A 5xx to any Cloudflare method but GET is left out, because the write it answers may have landed,
// and so is a 429 from the ACME server, a rate limit that lasts hours. A JSON preview escapes the
// quotes around the URL.
const transient =
  /acme: error: 5\d\d :: |GET \\?"https:\/\/api\.cloudflare\.com\/[^"\n]*\\?": 5\d\d |Could not automatically download and install resource plugin/u;

// `op run` masks the secrets in two streams at once, and a race in it can kill the run however the
// command was going, as whichever of Go's concurrent map errors the losing map call raises. The
// crash needs both lines: the masking frame alone also shows in the stack of any other crash.
const opCrash = /^fatal error: concurrent map (?:writes|(?:read|iteration|clone) and map write)$/mu;
const opMasking = /go\.1password\.io\/op\/op-cli\/command\/subprocess\/masking/u;

function isTransient(log: string): boolean {
  return transient.test(log) || (opCrash.test(log) && opMasking.test(log));
}

if (import.meta.main) {
  process.exitCode = await retryTransientPulumi({
    args: process.argv.slice(2),
    run: runStreamedProcess,
    clock: systemClock,
    retryAttempts: process.env['RETRY_ATTEMPTS'] ?? '',
    retryDelay: process.env['RETRY_DELAY'] ?? '',
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
