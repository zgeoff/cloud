import { expect, mock, test } from 'bun:test';
import { createFakeClock, runClockUntil } from '@zgeoff/testing/clock';
import type { Runner } from './run-process.ts';
import { buildStubK3sCurl } from './src/test-utils/build-stub-k3s-curl.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { waitForK3sAPI } from './wait-for-k3s-api.ts';

function setupTest() {
  const clock = createFakeClock();
  const printErr = mock<(text: string) => void>();

  // waits to the end, stepping the clock through each pause
  const wait = async (run: Runner) => {
    let isSettled = false;

    const waiting = (async () => {
      try {
        return await waitForK3sAPI({ run, clock, address: '100.64.0.7', port: 6443, printErr });
      } finally {
        isSettled = true;
      }
    })();

    await runClockUntil(clock, () => isSettled, { maxMs: 100_000 });

    return waiting;
  };

  return {
    clock,
    printErr,
    wait,
    curl: ['curl', '-sk', '-o', '/dev/null', '--max-time', '5', 'https://100.64.0.7:6443/livez'],
  };
}

test('it returns at once when the first try answers', async () => {
  const ctx = setupTest();
  const runner = buildStubRunner(buildStubK3sCurl(0));

  const exitCode = await waitForK3sAPI({
    run: runner.run,
    clock: ctx.clock,
    address: '100.64.0.7',
    port: 6443,
    printErr: ctx.printErr,
  });

  expect({ exitCode, stderr: ctx.printErr.mock.calls.flat().join('') }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  expect(runner.calls.map((call) => call.argv)).toStrictEqual([ctx.curl]);
  expect(ctx.clock.delays).toStrictEqual([]);
});

test('it pauses 2 seconds after each try that does not answer', async () => {
  const ctx = setupTest();
  const stub = buildStubK3sCurl(2);
  const pausesBeforeEachTry: number[] = [];

  const runner = buildStubRunner((call) => {
    pausesBeforeEachTry.push(ctx.clock.delays.length);

    return stub(call);
  });

  const exitCode = await ctx.wait(runner.run);

  expect({ exitCode, stderr: ctx.printErr.mock.calls.flat().join('') }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  expect(runner.calls.map((call) => call.argv)).toStrictEqual(
    Array.from({ length: 3 }, () => ctx.curl),
  );

  expect(pausesBeforeEachTry).toStrictEqual(Array.from({ length: 3 }, (_, index) => index));
  expect(ctx.clock.delays).toStrictEqual(Array.from({ length: 2 }, () => 2000));
});

test('it returns when the last of 30 tries answers', async () => {
  const ctx = setupTest();
  const stub = buildStubK3sCurl(29);
  const pausesBeforeEachTry: number[] = [];

  const runner = buildStubRunner((call) => {
    pausesBeforeEachTry.push(ctx.clock.delays.length);

    return stub(call);
  });

  const exitCode = await ctx.wait(runner.run);

  expect({ exitCode, stderr: ctx.printErr.mock.calls.flat().join('') }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  expect(runner.calls.map((call) => call.argv)).toStrictEqual(
    Array.from({ length: 30 }, () => ctx.curl),
  );

  expect(pausesBeforeEachTry).toStrictEqual(Array.from({ length: 30 }, (_, index) => index));
  expect(ctx.clock.delays).toStrictEqual(Array.from({ length: 29 }, () => 2000));
});

test('it fails naming the api after 30 tries that do not answer', async () => {
  const ctx = setupTest();
  const stub = buildStubK3sCurl(30);
  const pausesBeforeEachTry: number[] = [];

  const runner = buildStubRunner((call) => {
    pausesBeforeEachTry.push(ctx.clock.delays.length);

    return stub(call);
  });

  const exitCode = await ctx.wait(runner.run);

  expect({ exitCode, stderr: ctx.printErr.mock.calls.flat().join('') }).toStrictEqual({
    exitCode: 1,
    stderr: "k3s's API on geoffcloud, at 100.64.0.7:6443, did not answer\n",
  });

  expect(runner.calls.map((call) => call.argv)).toStrictEqual(
    Array.from({ length: 30 }, () => ctx.curl),
  );

  expect(pausesBeforeEachTry).toStrictEqual(Array.from({ length: 30 }, (_, index) => index));
  expect(ctx.clock.delays).toStrictEqual(Array.from({ length: 30 }, () => 2000));
});
