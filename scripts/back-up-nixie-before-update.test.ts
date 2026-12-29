import { expect, mock, test } from 'bun:test';
import { backUpNixieBeforeUpdate } from './back-up-nixie-before-update.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

// ready is what the wait for a ready nixie ends with, and job what the wait for the backup does
test.each([
  [
    'skips the backup on a first install',
    { state: '', ready: { exitCode: 0 }, job: 0, exitCode: 0, verbs: 'get' },
  ],
  [
    'skips the backup for an unchanged image',
    { state: 'nixie:2 1', ready: { exitCode: 0 }, job: 0, exitCode: 0, verbs: 'get' },
  ],
  [
    'backs up before the image changes',
    { state: 'nixie:1 1', ready: { exitCode: 0 }, job: 0, exitCode: 0, verbs: 'get create wait' },
  ],
  [
    'backs up a nixie that is ready again after a restart',
    {
      state: 'nixie:1 ',
      ready: { exitCode: 0 },
      job: 0,
      exitCode: 0,
      verbs: 'get wait create wait',
    },
  ],
  [
    'skips the backup when nixie stays not ready',
    {
      state: 'nixie:1 ',
      ready: {
        exitCode: 1,
        stderr: 'error: timed out waiting for the condition on statefulsets/nixie\n',
      },
      job: 0,
      exitCode: 0,
      verbs: 'get wait get',
    },
  ],
  [
    'fails when it cannot wait for nixie',
    {
      state: 'nixie:1 ',
      ready: { exitCode: 1, stderr: 'Unable to connect to the server\n' },
      job: 0,
      exitCode: 1,
      verbs: 'get wait get',
    },
  ],
  [
    'backs up a nixie that is ready once a wait that lost the API ends',
    {
      state: 'nixie:1 ',
      ready: {
        exitCode: 1,
        stderr: 'error: timed out waiting for the condition on statefulsets/nixie\n',
      },
      again: { stdout: 'nixie:1 1' },
      job: 0,
      exitCode: 0,
      verbs: 'get wait get create wait',
    },
  ],
  [
    'fails when the API is still gone after the wait',
    {
      state: 'nixie:1 ',
      ready: {
        exitCode: 1,
        stderr: 'error: timed out waiting for the condition on statefulsets/nixie\n',
      },
      again: { exitCode: 1, stderr: 'Unable to connect to the server\n' },
      job: 0,
      exitCode: 1,
      verbs: 'get wait get',
    },
  ],
  [
    'fails when the backup does not complete',
    {
      state: 'nixie:1 1',
      ready: { exitCode: 0 },
      job: 1,
      exitCode: 1,
      verbs: 'get create wait logs logs',
    },
  ],
])('it %s', async (_name, row) => {
  let reads = 0;

  const runner = buildStubRunner((call) => {
    if (call.argv.includes('statefulset/nixie')) {
      return row.ready;
    }

    // the read after a wait that failed
    if (call.argv.includes('get') && ++reads === 2) {
      return 'again' in row ? row.again : { stdout: row.state };
    }

    return { stdout: row.state, exitCode: call.argv.includes('wait') ? row.job : 0 };
  });

  const exitCode = await backUpNixieBeforeUpdate({
    image: 'nixie:2',
    kubeconfig: 'config',
    run: runner.run,
    nowMs: 1,
    print: mock<(text: string) => void>(),
  });

  const verbs = runner.calls.map((call) => call.argv[5]).join(' ');

  expect({ exitCode, verbs }).toStrictEqual({ exitCode: row.exitCode, verbs: row.verbs });
});
