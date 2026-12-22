import type { StreamedRunner } from '../../run-streamed-process.ts';
import { buildStubRunner } from './build-stub-runner.ts';
import type { StubCall, StubHandler } from './build-stub-runner.ts';

export interface StubStreamedRunner {
  readonly run: StreamedRunner;

  readonly calls: readonly StubCall[];
}

// Answers as buildStubRunner does, and hands each answer's output to the call's print functions. A
// call that merges stderr gets the answer's stdout before its stderr.
export function buildStubStreamedRunner(...handlers: readonly StubHandler[]): StubStreamedRunner {
  const stub = buildStubRunner(...handlers);

  return {
    run: async (argv, options = {}) => {
      const { printOut, printErr, mergeStderr = false, ...rest } = options;

      const result = await stub.run(argv, rest);

      const stdout = mergeStderr ? Buffer.concat([result.stdout, result.stderr]) : result.stdout;
      const stderr = mergeStderr ? Buffer.alloc(0) : result.stderr;

      printOut?.(stdout.toString());
      printErr?.(stderr.toString());

      return { ...result, stdout, stderr };
    },
    calls: stub.calls,
  };
}
