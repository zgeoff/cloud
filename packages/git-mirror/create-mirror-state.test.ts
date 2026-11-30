import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMirrorState } from './create-mirror-state.ts';

async function setupTest() {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'git-mirror-state-'));

  onTestFinished(() => rm(stateDirectory, { recursive: true, force: true }));

  return { stateDirectory };
}

test('#createMirrorState reads back what an earlier run wrote', async () => {
  const ctx = await setupTest();
  const first = await createMirrorState(ctx.stateDirectory);

  await first.writeUse('github.com/a/b.git', 1000);
  await first.writeSkip('github.com/a/c.git', 5000);
  await first.writeRepoID('github.com/a/b.git', 42, 2000);

  const second = await createMirrorState(ctx.stateDirectory);

  expect([
    second.findLastUsedMs('github.com/a/b.git'),
    second.isSkipped('github.com/a/c.git', 4999),
    second.isSkipped('github.com/a/c.git', 5000),
    second.findRepoID('github.com/a/b.git'),
  ]).toStrictEqual([1000, true, false, { id: 42, checkedAtMs: 2000 }]);
});

test('#createMirrorState forgets the use and the repo ID of a removed mirror, and keeps its skip', async () => {
  const ctx = await setupTest();
  const state = await createMirrorState(ctx.stateDirectory);

  await state.writeUse('github.com/a/b.git', 1000);
  await state.writeRepoID('github.com/a/b.git', 42, 2000);
  await state.writeSkip('github.com/a/b.git', 9000);
  await state.removeMirror('github.com/a/b.git');

  const reread = await createMirrorState(ctx.stateDirectory);

  expect([
    reread.findLastUsedMs('github.com/a/b.git'),
    reread.findRepoID('github.com/a/b.git'),
    reread.isSkipped('github.com/a/b.git', 1),
  ]).toStrictEqual([undefined, undefined, true]);
});

test.each([
  ['a schema mismatch', '{"lastUsedMs": 3}'],
  ['a JSON syntax error', '{"lastUsedMs":{"github.com/a/b.git":1'],
])('#createMirrorState starts empty from a state file with %s', async (_title, text) => {
  const ctx = await setupTest();

  await writeFile(join(ctx.stateDirectory, 'state.json'), text);

  const state = await createMirrorState(ctx.stateDirectory);

  expect(state.findLastUsedMs('github.com/a/b.git')).toBeUndefined();
});
