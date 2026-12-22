import { expect, onTestFinished, test } from 'bun:test';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { isProcessStatAlive } from './is-process-stat-alive.ts';
import { removeProcessTree } from './remove-process-tree.ts';

function setupTest() {
  const temp = createTempDir('remove-process-tree-');

  return { grandchildFile: join(temp.path, 'grandchild') };
}

test('it kills the process and its grandchild', async () => {
  const ctx = setupTest();

  // the parent becomes a sleep once its child is gone, so it cannot exit before the SIGKILL
  const parent = Bun.spawn(
    [
      'sh',
      '-c',
      `sh -c 'sleep 60 & echo $! > "$0.part"; mv "$0.part" "$0"; wait' "$0"; exec sleep 60`,
      ctx.grandchildFile,
    ],
    { detached: true },
  );

  onTestFinished(() => {
    try {
      process.kill(-parent.pid, 'SIGTERM');
    } catch {
      // the group has no process left
    }
  });

  const pidText = await waitFor(() => Bun.file(ctx.grandchildFile).text());

  const grandchild = pidText.trim();

  removeProcessTree(parent.pid);

  await parent.exited;

  await waitFor(async () => {
    const stat = await Bun.file(`/proc/${grandchild.trim()}/stat`)
      .text()
      .catch(() => '0 (gone) X');

    expect(isProcessStatAlive(stat)).toBeFalse();
  });

  expect(parent.signalCode).toBe('SIGKILL');
});
