import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

function setupTest() {
  const temp = createTempDir('fail-held-prod-apply-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'fail-held-prod-apply.sh'),
    args: [],
    commands: [],
  };
}

test('it fails a held run and names the runbook section to follow', async () => {
  const ctx = setupTest();

  const result = await runBashScript({
    ...ctx,
    env: { OUTCOME: 'held', REVISION: '2222222222222222222222222222222222222222' },
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout:
      '::error::The guard held the apply of revision 2222222222222222222222222222222222222222, so prod is behind main. Follow docs/runbooks/prod-apply.md#answer-a-held-run.\n',
    stderr: '',
  });
});

test('it passes a run that applied', async () => {
  const ctx = setupTest();

  const result = await runBashScript({
    ...ctx,
    env: { OUTCOME: 'apply', REVISION: '2222222222222222222222222222222222222222' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

test('it refuses an outcome it does not know as a usage error', async () => {
  const ctx = setupTest();

  const result = await runBashScript({
    ...ctx,
    env: { OUTCOME: 'Held', REVISION: '2222222222222222222222222222222222222222' },
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: "fail-held-prod-apply: OUTCOME is 'Held', not apply or held\n",
  });
});

test('it refuses a missing revision as a usage error', async () => {
  const ctx = setupTest();

  const result = await runBashScript({ ...ctx, env: { OUTCOME: 'held' } });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'fail-held-prod-apply: set REVISION\n',
  });
});
