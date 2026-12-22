import { expect, mock, test } from 'bun:test';
import { buildStubStreamedRunner } from './build-stub-streamed-runner.ts';

test('it prints each stream of an answer and records the call without its print functions', async () => {
  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();
  const runner = buildStubStreamedRunner(() => ({ exitCode: 3, stdout: 'out\n', stderr: 'err\n' }));

  const result = await runner.run(['tool', 'go'], {
    cwd: '/srv/example',
    stdin: Buffer.from('input'),
    printOut,
    printErr,
  });

  expect(result).toStrictEqual({
    exitCode: 3,
    stdout: Buffer.from('out\n'),
    stderr: Buffer.from('err\n'),
    timedOut: false,
  });

  expect({ out: printOut.mock.calls, err: printErr.mock.calls }).toStrictEqual({
    out: [['out\n']],
    err: [['err\n']],
  });

  expect(runner.calls).toStrictEqual([
    { argv: ['tool', 'go'], stdin: 'input', options: { cwd: '/srv/example' } },
  ]);
});

test('it puts an answer s stderr after its stdout for a call that merges them', async () => {
  const printOut = mock<(text: string) => void>();
  const runner = buildStubStreamedRunner(() => ({ stdout: 'out\n', stderr: 'err\n' }));

  const result = await runner.run(['tool'], { mergeStderr: true, printOut });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from('out\nerr\n'),
    stderr: Buffer.alloc(0),
    timedOut: false,
  });

  expect(printOut.mock.calls).toStrictEqual([['out\nerr\n']]);
});

test('it exits 97 on a call that no handler answers', async () => {
  const runner = buildStubStreamedRunner();

  const result = await runner.run(['tool', 'go']);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: Buffer.alloc(0),
    stderr: Buffer.from('unexpected: ["tool","go"]\n'),
    timedOut: false,
  });
});
