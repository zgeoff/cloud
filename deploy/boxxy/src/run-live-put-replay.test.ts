import { expect, onTestFinished, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runLivePutReplay } from './run-live-put-replay.ts';

async function setupTest() {
  const folder = await mkdtemp(path.join(tmpdir(), 'boxxy-replay-'));

  onTestFinished(() => rm(folder, { recursive: true, force: true }));

  return { file: path.join(folder, 'live-put.json') };
}

test('it reports a failed replay when the server refuses the connection', async () => {
  const ctx = await setupTest();

  await Bun.write(ctx.file, JSON.stringify({ commit: 'c0ffee', files: {} }));

  const replay = await runLivePutReplay({
    url: 'http://127.0.0.1:1',
    token: 'deploy-token-3333',
    file: ctx.file,
    fetch,
  });

  expect(replay).toStrictEqual({
    kind: 'failed',
    message: expect.stringContaining('the put of the kept version failed: '),
  });
});
