// Checks the fixture-image wrapper, then runs the tests of the gateway image, the backup, the restore
// and their helpers against the fixture images: `bun scripts/run-atc-gateway-fixture-tests.ts`.

import { join } from 'node:path';
import type { AttachedIO } from './run-attached-or-exit.ts';
import { runAttachedOrExit } from './run-attached-or-exit.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import { withExitCode } from './with-exit-code.ts';

export interface RunATCGatewayFixtureTestsOptions extends AttachedIO {
  readonly repo: string;
}

const fixtureTests = [
  'images/atc-gateway/backup/backup.fixtures.test.ts',
  'scripts/e2e/journey-atc-gateway-restore.fixtures.test.ts',
  'scripts/src/test-utils/run-backup.fixtures.test.ts',
  'scripts/src/test-utils/run-backup-shell.fixtures.test.ts',
  'scripts/src/test-utils/start-gateway.fixtures.test.ts',
  'scripts/src/test-utils/wait-for-ready.fixtures.test.ts',
];

const lanes = [
  'bun run test:images scripts/e2e/build-atc-gateway-image.images.test.ts',
  `bun run test:fixtures ${fixtureTests.join(' ')}`,
];

export function runATCGatewayFixtureTests(
  options: Readonly<RunATCGatewayFixtureTestsOptions>,
): Promise<number> {
  return withExitCode(options.printErr, async () => {
    const inRepo = { cwd: options.repo };

    // this file runs the wrapper itself, so it runs outside it
    await runAttachedOrExit(
      options,
      [
        'bun',
        'run',
        'test:fixtures',
        'scripts/src/test-utils/shell/with-fixture-images.fixtures.test.ts',
      ],
      inRepo,
    );

    await runAttachedOrExit(
      options,
      [
        'bash',
        'scripts/src/test-utils/shell/with-fixture-images.sh',
        'bash',
        '-c',
        lanes.join(' && '),
      ],
      inRepo,
    );

    return 0;
  });
}

if (import.meta.main) {
  process.exitCode = await runATCGatewayFixtureTests({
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
