import { expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { createDriftCheckTree } from './create-drift-check-tree.ts';

test('it holds the scripts of the host s tree beside an empty infra', async () => {
  const temp = createTempDir('create-drift-check-tree-');
  const scripts = createDriftCheckTree(temp.path);

  const names = await readdir(scripts);

  expect(names.toSorted()).toStrictEqual([
    'build-missing-program-result.ts',
    'check-scheduled-drift.ts',
    'drift-check-outcome.ts',
    'exit-error.ts',
    'find-json-field.ts',
    'format-error.ts',
    'get-exit-code.ts',
    'hold-host-prod-lock.ts',
    'hold-prod-lock.ts',
    'record-drift-check-outcome.ts',
    'retry-transient-pulumi.ts',
    'run-host-drift-check.ts',
    'run-process.ts',
    'run-streamed-process.ts',
    'system-clock.ts',
    'with-exit-code.ts',
  ]);

  const infra = await readdir(join(temp.path, 'infra'));

  expect(infra).toStrictEqual([]);
});
