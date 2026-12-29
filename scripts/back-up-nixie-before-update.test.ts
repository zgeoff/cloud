import { expect, mock, test } from 'bun:test';
import { backUpNixieBeforeUpdate } from './back-up-nixie-before-update.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

// one call reads the StatefulSet; a backup adds the create and the wait, and a failed one its logs
test.each([
  ['skips the backup on a first install', { state: '', wait: 0, exitCode: 0, calls: 1 }],
  [
    'skips the backup for an unchanged image',
    { state: 'nixie:2 1', wait: 0, exitCode: 0, calls: 1 },
  ],
  [
    'skips the backup when nixie is not ready',
    { state: 'nixie:1 ', wait: 0, exitCode: 0, calls: 1 },
  ],
  ['backs up before the image changes', { state: 'nixie:1 1', wait: 0, exitCode: 0, calls: 3 }],
  [
    'fails when the backup does not complete',
    { state: 'nixie:1 1', wait: 1, exitCode: 1, calls: 5 },
  ],
])('it %s', async (_name, row) => {
  const runner = buildStubRunner((call) => ({
    stdout: row.state,
    exitCode: call.argv.includes('wait') ? row.wait : 0,
  }));

  const exitCode = await backUpNixieBeforeUpdate({
    image: 'nixie:2',
    kubeconfig: 'config',
    run: runner.run,
    nowMs: 1,
    print: mock<(text: string) => void>(),
  });

  expect({ exitCode, calls: runner.calls.length }).toStrictEqual({
    exitCode: row.exitCode,
    calls: row.calls,
  });
});
