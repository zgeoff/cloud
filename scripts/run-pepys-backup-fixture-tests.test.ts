import { expect, mock, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runPepysBackupFixtureTests } from './run-pepys-backup-fixture-tests.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

async function setupTest() {
  const repo = createTempDir('run-pepys-backup-fixture-tests-').path;

  await mkdir(join(repo, 'infra/shared'), { recursive: true });

  await writeFile(
    join(repo, 'infra/shared/pepys-images.ts'),
    `export const pepysImages = {
  garageImage: 'example/garage:1',
  rcloneImage: 'example/rclone:1',
} as const;
`,
  );

  return {
    repo,

    // the retrying pull script, which every pinned image goes through
    pull: `bash ${join(import.meta.dir, 'pull-image.sh')} -i`,
    printOut: mock<(text: string) => void>(),
    printErr: mock<(text: string) => void>(),
  };
}

test('it pulls both pinned images, then runs the fixture with their names', async () => {
  const ctx = await setupTest();

  const runner = buildStubRunner(() => ({}));

  const exitCode = await runPepysBackupFixtureTests({ ...ctx, runAttached: runner.run });

  expect({ exitCode, calls: runner.calls.map((call) => call.argv.join(' ')) }).toStrictEqual({
    exitCode: 0,
    calls: [
      `${ctx.pull} example/garage:1`,
      `${ctx.pull} example/rclone:1`,
      'env PEPYS_GARAGE_IMAGE=example/garage:1 PEPYS_RCLONE_IMAGE=example/rclone:1 bun run test:fixtures deploy/pepys/backup/backup.fixtures.test.ts',
    ],
  });
});

test('it runs no test when a pull fails', async () => {
  const ctx = await setupTest();

  const runner = buildStubRunner(() => ({ exitCode: 1, stderr: 'pull refused\n' }));

  const exitCode = await runPepysBackupFixtureTests({ ...ctx, runAttached: runner.run });

  expect({ exitCode, calls: runner.calls.map((call) => call.argv.join(' ')) }).toStrictEqual({
    exitCode: 1,
    calls: [`${ctx.pull} example/garage:1`],
  });
});
