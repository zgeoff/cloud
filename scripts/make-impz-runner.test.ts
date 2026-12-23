import { expect, test } from 'bun:test';
import { makeImpzRunner } from './make-impz-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

test.each([
  [
    ['image', 'ls', '--json'],
    ['images', 'list'],
  ],
  [
    ['image', 'rm', 'agent-abc1234'],
    ['images', 'remove', 'agent-abc1234'],
  ],
  [
    ['image', 'pin', 'agent-abc1234'],
    ['images', 'pin', 'agent-abc1234'],
  ],
  [
    ['image', 'unpin', 'agent-abc1234'],
    ['images', 'unpin', 'agent-abc1234'],
  ],
  [
    ['image', 'alias', 'agent', 'agent-abc1234'],
    ['images', 'alias', 'agent', 'agent-abc1234'],
  ],
  [
    ['image', 'build', '/work/images/agent', '--name', 'agent-abc1234'],
    ['images', 'build', '/work/images/agent', '--name', 'agent-abc1234'],
  ],
  [['ls', '--json'], ['list']],
  [
    ['new', 'agent-check-abc1234', '--image', 'agent-abc1234'],
    ['create', 'agent-check-abc1234', '--image', 'agent-abc1234'],
  ],
  [
    ['rm', 'agent-check-abc1234'],
    ['remove', 'agent-check-abc1234'],
  ],
  [['info', '--json'], ['info']],
])('it runs impz %j as %j on an impz that has create', async (args, renamed) => {
  const stub = buildStubRunner(() => ({ stdout: '[]\n' }));
  const run = makeImpzRunner(stub.run);

  const result = await run(['impz', ...args], { timeoutMs: 5000 });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from('[]\n'),
    stderr: Buffer.from(''),
    timedOut: false,
  });

  expect(stub.calls).toStrictEqual([
    { argv: ['impz', 'create', '--help'], stdin: '', options: {} },
    { argv: ['impz', ...renamed], stdin: '', options: { timeoutMs: 5000 } },
  ]);
});

test('it runs each call as written on an impz that lacks create, and asks for the help once', async () => {
  const stub = buildStubRunner((call) =>
    call.argv[1] === 'create' ? { exitCode: 1, stderr: 'impz: unknown command create\n' } : {},
  );

  const run = makeImpzRunner(stub.run);

  await run(['impz', 'image', 'ls', '--json']);
  await run(['impz', 'rm', 'agent-check-abc1234']);

  expect(stub.calls.map((call) => call.argv)).toStrictEqual([
    ['impz', 'create', '--help'],
    ['impz', 'image', 'ls', '--json'],
    ['impz', 'rm', 'agent-check-abc1234'],
  ]);
});

test.each([
  ['a signal stopped it', 143],
  ['impz did not start', 127],
])('it asks for the help again when %s, with exit code %d', async (_reason, firstExitCode) => {
  const exitCodes = [firstExitCode, 0];

  const stub = buildStubRunner((call) =>
    call.argv[1] === 'create' ? { exitCode: exitCodes.shift() ?? 0 } : {},
  );

  const run = makeImpzRunner(stub.run);

  await run(['impz', 'image', 'ls', '--json']);
  await run(['impz', 'rm', 'agent-check-abc1234']);

  expect(stub.calls.map((call) => call.argv)).toStrictEqual([
    ['impz', 'create', '--help'],
    ['impz', 'image', 'ls', '--json'],
    ['impz', 'create', '--help'],
    ['impz', 'remove', 'agent-check-abc1234'],
  ]);
});

test.each([
  [['git', 'rm', '--json']],
  [['impz', 'exec', 'agent-check-abc1234', '--', 'tool', '--json']],
  [['impz', 'cp', 'new', 'agent-check-abc1234:/rm']],
])('it passes %j through without asking for the help', async (argv) => {
  const stub = buildStubRunner(() => ({}));
  const run = makeImpzRunner(stub.run);

  await run(argv, { timeoutMs: 5000 });

  expect(stub.calls).toStrictEqual([{ argv, stdin: '', options: { timeoutMs: 5000 } }]);
});
