import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { readSwitchCalls } from './read-switch-calls.ts';

function setupTest() {
  const temp = createTempDir('read-switch-calls-');

  return { tempDirectory: temp.path, stubDirectory: join(temp.path, 'bin') };
}

test("it reads each call with the snapshot folder's name masked", async () => {
  const ctx = setupTest();
  const tool = createStubBin(ctx.stubDirectory, 'docker');

  const run = Bun.spawn([
    tool.path,
    `${ctx.tempDirectory}/tmp/tmp.Ab12:/src:ro`,
    `${ctx.tempDirectory}/tmp/tmp.Ab12.running`,
    `${ctx.tempDirectory}/home`,
  ]);

  await run.exited;

  expect(readSwitchCalls(ctx.stubDirectory, ctx.tempDirectory)).toStrictEqual([
    ['docker', 'SNAPSHOT:/src:ro', 'SNAPSHOT.running', `${ctx.tempDirectory}/home`],
  ]);
});

test('it masks the snapshot folder under a temp folder whose ancestor is named tmp.outer', async () => {
  const ctx = setupTest();
  const tempDirectory = join(ctx.tempDirectory, 'tmp.outer', 'case');
  const tool = createStubBin(ctx.stubDirectory, 'docker');
  const run = Bun.spawn([tool.path, `${tempDirectory}/tmp/tmp.Ab12:/src:ro`]);

  await run.exited;

  expect(readSwitchCalls(ctx.stubDirectory, tempDirectory)).toStrictEqual([
    ['docker', 'SNAPSHOT:/src:ro'],
  ]);
});
