import { join } from 'node:path';
import { runProcess } from '../../run-process.ts';
import type { StubAnswer, StubCall, StubHandler } from './build-stub-runner.ts';
import { createStubLeaseKubectl } from './create-stub-lease-kubectl.ts';

// Answers a runner's kubectl calls from the Leases in the store, through the stand-in that
// createStubLeaseKubectl writes to the directory.
export function createStubLeaseHandler(directory: string, storeDirectory: string): StubHandler {
  createStubLeaseKubectl(directory, { storeDirectory });

  return (call) => (call.argv[0] === 'kubectl' ? runKubectl(directory, call) : undefined);
}

async function runKubectl(directory: string, call: StubCall): Promise<StubAnswer> {
  const result = await runProcess([join(directory, 'kubectl'), ...call.argv.slice(1)], {
    stdin: Buffer.from(call.stdin),
  });

  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}
