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

  // the parent stops itself once its child is gone, so only the SIGKILL can end it
  const parent = Bun.spawn(
    [
      'sh',
      '-c',
      `sh -c 'sleep 60 & echo $! > "$0.part"; mv "$0.part" "$0"; wait' "$0"; kill -STOP $$`,
      ctx.grandchildFile,
    ],
    { detached: true },
  );

  onTestFinished(() => {
    try {
      process.kill(-parent.pid, 'SIGKILL');
    } catch {
      // the group has no process left
    }
  });

  const grandchild = await waitFor(() => Bun.file(ctx.grandchildFile).text());

  removeProcessTree(parent.pid);

  await parent.exited;

  await waitFor(async () => {
    const stat = await Bun.file(`/proc/${grandchild}/stat`)
      .text()
      .catch(() => '0 (gone) X');

    expect(isProcessStatAlive(stat)).toBeFalse();
  });

  expect(parent.signalCode).toBe('SIGKILL');
});
