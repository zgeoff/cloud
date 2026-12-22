import { expect, onTestFinished, test } from 'bun:test';
import { buildSpendProxyIO } from '../../build-spend-proxy-io.ts';
import { buildStubProxyOutput } from './build-stub-proxy-output.ts';

function setupTest() {
  const output = buildStubProxyOutput(buildSpendProxyIO());
  const child = output.io.runProxy(['bash', '-c', 'echo started; exec sleep 30']);

  onTestFinished(async () => {
    child.kill('SIGKILL');

    await child.exited;
  });

  return { output, child, reader: child.stdout.getReader() };
}

test("it passes on the program's own output", async () => {
  const ctx = setupTest();

  const first = await ctx.reader.read();

  expect(new TextDecoder().decode(first.value)).toBe('started\n');
});

test('it fails the read under way once the output breaks, and leaves the program running', async () => {
  const ctx = setupTest();

  await ctx.reader.read();

  const reading = ctx.reader.read();

  ctx.output.breakOutput(new Error('the pipe broke'));

  await expect(reading).rejects.toThrow('the pipe broke');

  expect(ctx.child.exitCode).toBeNull();
});
