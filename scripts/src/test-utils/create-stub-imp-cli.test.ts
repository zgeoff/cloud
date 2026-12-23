import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../../run-process.ts';
import { createStubImpCLI } from './create-stub-imp-cli.ts';

async function setupTest() {
  const directory = await mkdtemp(join(tmpdir(), 'create-stub-imp-cli-'));

  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  return { directory };
}

test('it keeps the imps that one call creates for the next call, and logs each argv', async () => {
  const ctx = await setupTest();

  const imp = await createStubImpCLI(ctx.directory, {
    images: [{ name: 'agent-abc1234', digest: 'imp-build-2' }],
  });

  await runProcess([
    join(imp.bin, 'impz'),
    'create',
    'agent-check-abc1234',
    '--image',
    'agent-abc1234',
    '--memory',
    '1024',
    '--max-memory',
    '2048',
  ]);

  const listed = await runProcess([join(imp.bin, 'impz'), 'list']);

  expect(listed).toStrictEqual({
    exitCode: 0,
    stdout: Buffer.from('[{"name":"agent-check-abc1234","image":"agent-abc1234"}]\n'),
    stderr: Buffer.from(''),
    timedOut: false,
  });

  const calls = await imp.readCalls();
  const state = await imp.readState();

  expect(calls).toStrictEqual([
    [
      'create',
      'agent-check-abc1234',
      '--image',
      'agent-abc1234',
      '--memory',
      '1024',
      '--max-memory',
      '2048',
    ],
    ['list'],
  ]);

  expect(state).toStrictEqual({
    images: [{ name: 'agent-abc1234', digest: 'imp-build-2' }],
    imps: [{ name: 'agent-check-abc1234', image: 'agent-abc1234' }],
  });
});

test('it answers a failing call with buildStubImp’s exit code and stderr', async () => {
  const ctx = await setupTest();
  const imp = await createStubImpCLI(ctx.directory, { images: [] });
  const result = await runProcess([join(imp.bin, 'impz'), 'remove', 'agent-check-abc1234']);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: Buffer.from(''),
    stderr: Buffer.from(
      '{"error":{"kind":"refused","code":"NOT_FOUND","message":"imp agent-check-abc1234 not found","data":{"kind":"imp","name":"agent-check-abc1234"}}}\n',
    ),
    timedOut: false,
  });
});

test('it fails a call it does not model with exit 97', async () => {
  const ctx = await setupTest();
  const imp = await createStubImpCLI(ctx.directory, { images: [] });
  const result = await runProcess([join(imp.bin, 'impz'), 'exec', 'agent-check-abc1234']);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: Buffer.from(''),
    stderr: Buffer.from('unexpected: ["impz","exec","agent-check-abc1234"]\n'),
    timedOut: false,
  });
});
