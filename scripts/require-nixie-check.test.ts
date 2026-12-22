import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

function setupTest() {
  const temp = createTempDir('require-nixie-check-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'require-nixie-check.sh'),
    args: [],
    commands: [],
    env: {},
  };
}

test('it passes when the doctor succeeded', async () => {
  const ctx = setupTest();

  const result = await runBashScript({ ...ctx, env: { NIXIE_DOCTOR_CHECK: 'success' } });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: "nixie's prod doctor passed\n",
    stderr: '',
  });
});

test.each([
  { title: 'fails and names the outcome when the doctor failed', outcome: 'failure' },
  { title: 'fails when the doctor was cancelled', outcome: 'cancelled' },
])('it $title', async (row) => {
  const ctx = setupTest();

  const result = await runBashScript({ ...ctx, env: { NIXIE_DOCTOR_CHECK: row.outcome } });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: `::error::nixie's prod doctor ended '${row.outcome}'; the apply job's step Check nixie with its doctor logs why\n`,
    stderr: '',
  });
});

test('it fails when the doctor gave no outcome', async () => {
  const ctx = setupTest();

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout:
      "::error::nixie's prod doctor ended ''; the apply job's step Check nixie with its doctor logs why\n",
    stderr: '',
  });
});
