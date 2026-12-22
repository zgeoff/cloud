import { expect, test } from 'bun:test';
import { buildStubRefGH } from './build-stub-ref-gh.ts';
import { buildStubRunner } from './build-stub-runner.ts';

test('it answers an update of a ref with the given answer', async () => {
  const stub = buildStubRunner(buildStubRefGH({ exitCode: 1, stderr: 'gh: refused\n' }));

  const result = await stub.run([
    'gh',
    'api',
    '--method',
    'PATCH',
    'repos/zgeoff/cloud/git/refs/tags/v1',
  ]);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: Buffer.from(''),
    stderr: Buffer.from('gh: refused\n'),
    timedOut: false,
  });
});

test('it leaves any other call unanswered', async () => {
  const stub = buildStubRunner(buildStubRefGH({}));

  const result = await stub.run(['gh', 'api', 'repos/zgeoff/cloud']);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: Buffer.from(''),
    stderr: Buffer.from('unexpected: ["gh","api","repos/zgeoff/cloud"]\n'),
    timedOut: false,
  });
});
