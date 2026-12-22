// It imports nothing outside Bun: the agent image's git archive runs scripts from a clone without
// node_modules.

import type { RunResult } from './run-process.ts';

export function buildMissingProgramResult(argv: readonly string[], error: Error): RunResult {
  return {
    exitCode: 127,
    stdout: Buffer.alloc(0),
    stderr: Buffer.from(`${argv[0] ?? ''}: ${error.message}\n`),
    timedOut: false,
  };
}
