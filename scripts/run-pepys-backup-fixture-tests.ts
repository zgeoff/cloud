// Pulls the pinned images of pepys's Garage and its backup, then runs the backup fixture on them:
// `bun scripts/run-pepys-backup-fixture-tests.ts`.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import invariant from 'tiny-invariant';
import { buildPullImageArgv } from './build-pull-image-argv.ts';
import type { AttachedIO } from './run-attached-or-exit.ts';
import { runAttachedOrExit } from './run-attached-or-exit.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import { withExitCode } from './with-exit-code.ts';

export interface RunPepysBackupFixtureTestsOptions extends AttachedIO {
  readonly repo: string;
}

export function runPepysBackupFixtureTests(
  options: Readonly<RunPepysBackupFixtureTestsOptions>,
): Promise<number> {
  return withExitCode(options.printErr, async () => {
    const pins = await readFile(join(options.repo, 'infra/shared/pepys-images.ts'), 'utf8');

    const garageImage = /garageImage: '(?<image>[^']+)'/u.exec(pins)?.groups?.['image'];
    const rcloneImage = /rcloneImage: '(?<image>[^']+)'/u.exec(pins)?.groups?.['image'];

    invariant(garageImage !== undefined && rcloneImage !== undefined);

    // each pull that the registry fails is tried again, where one failed pull would fail the job
    await runAttachedOrExit(options, buildPullImageArgv(garageImage));
    await runAttachedOrExit(options, buildPullImageArgv(rcloneImage));

    await runAttachedOrExit(
      options,
      [
        'env',
        `PEPYS_GARAGE_IMAGE=${garageImage}`,
        `PEPYS_RCLONE_IMAGE=${rcloneImage}`,
        'bun',
        'run',
        'test:fixtures',
        'deploy/pepys/backup/backup.fixtures.test.ts',
      ],
      { cwd: options.repo },
    );

    return 0;
  });
}

if (import.meta.main) {
  process.exitCode = await runPepysBackupFixtureTests({
    repo: join(import.meta.dir, '..'),
    runAttached: runAttachedProcess,
    printOut: (text) => {
      process.stdout.write(text);
    },
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
