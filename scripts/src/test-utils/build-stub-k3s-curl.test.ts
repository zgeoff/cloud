import { expect, test } from 'bun:test';
import { buildStubK3sCurl } from './build-stub-k3s-curl.ts';
import { buildStubRunner } from './build-stub-runner.ts';

test('it exits 28 for each unanswered try, and then answers', async () => {
  const stub = buildStubRunner(buildStubK3sCurl(1));

  const first = await stub.run(['curl', '-sk', 'https://geoffcloud:6443/livez']);
  const second = await stub.run(['curl', '-sk', 'https://geoffcloud:6443/livez']);

  expect([first, second]).toStrictEqual([
    { exitCode: 28, stdout: Buffer.from(''), stderr: Buffer.from(''), timedOut: false },
    { exitCode: 0, stdout: Buffer.from(''), stderr: Buffer.from(''), timedOut: false },
  ]);
});

test('it leaves a call to another URL unanswered', async () => {
  const stub = buildStubRunner(buildStubK3sCurl(0));

  const result = await stub.run(['curl', 'https://example.test/']);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: Buffer.from(''),
    stderr: Buffer.from('unexpected: ["curl","https://example.test/"]\n'),
    timedOut: false,
  });
});
