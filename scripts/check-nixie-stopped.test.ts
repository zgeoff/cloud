import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

function setupTest(failure: string) {
  const temp = createTempDir('check-nixie-stopped-');
  const stubDirectory = join(temp.path, 'bin');

  createStubBin(stubDirectory, 'sleep');

  createStubBin(stubDirectory, 'kubectl', {
    script: `#!/bin/sh
case "$5" in
  "$FAILURE") echo unexpected; exit 0 ;;
  pvc/nixie-data) echo :local-path-retain:nixie.phase=stopped ;;
  statefulset/nixie)
    if [ "$FAILURE" = replica ] && [ ! -e scaled ]; then
      : > scaled
      echo 0:1
    else
      echo 0:0
    fi ;;
  deployment/nixie-web) echo 0: ;;
  cronjob/nixie-backup)
    if [ "$FAILURE" = drain ] && [ ! -e drained ]; then
      : > drained
      echo true:running
    else
      echo true:
    fi ;;
  pods)
    if [ "$FAILURE" = mount ]; then echo data-nixie-0
    elif [ "$7" != -l ]; then echo nixie-data
    fi ;;
  pvc/data-nixie-0) echo :Bound:local-path-retain:uid:fixture ;;
  pv/fixture) echo :Retain:nixie:data-nixie-0:uid ;;
  *) exit 1 ;;
esac
`,
  });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'check-nixie-stopped.sh'),
    commands: [],
    args: [],
    env: { FAILURE: failure },
  };
}

test('it accepts zero replicas, no active pods, a suspended backup and a retained bound volume', async () => {
  const result = await runBashScript(setupTest(''));

  expect(result.exitCode).toBe(0);
});

test.each(['drain', 'replica'])(
  'it waits for the backup or workload to finish (%s)',
  async (state) => {
    const result = await runBashScript(setupTest(state));

    expect(result.exitCode).toBe(0);
  },
);

test.each([
  'pvc/nixie-data',
  'mount',
  'statefulset/nixie',
  'deployment/nixie-web',
  'cronjob/nixie-backup',
  'pods',
  'pvc/data-nixie-0',
  'pv/fixture',
])('it refuses unexpected state for %s', async (resource) => {
  const result = await runBashScript(setupTest(resource));

  expect(result.exitCode).toBe(1);
});
