import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFeedRoute } from './check-feed-route.ts';
import { checkTelemetryTools } from './check-telemetry-tools.ts';

// Compiles the entries as the image does, runs the compiled API's `passkeys` command on an empty
// auth folder, then serves the API on an empty store and asks for the change feed. A bundle that
// stops at start, such as one whose bundler drops a library's start-up code, fails here before it
// reaches an image. Run it after `bun install` in this folder.
//
//   bun check-api-binary.ts
const workDirectory = await mkdtemp(join(tmpdir(), 'pepys-api-binary-'));

try {
  const binDirectory = join(workDirectory, 'bin');
  const authDirectory = join(workDirectory, 'auth');

  await mkdir(authDirectory);
  await checkTelemetryTools(join(workDirectory, 'store'));

  const compile = Bun.spawnSync(
    [process.execPath, join(import.meta.dir, 'compile-entries.ts'), binDirectory],
    {
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );

  if (compile.exitCode !== 0) {
    throw new Error(`compile-entries.ts exited ${compile.exitCode}`);
  }

  const passkeys = Bun.spawnSync([join(binDirectory, 'pepys-api'), 'passkeys'], {
    env: { PATH: process.env['PATH'] ?? '', PEPYS_AUTH_DIR: authDirectory },
    stdio: ['ignore', 'inherit', 'inherit'],
  });

  if (passkeys.exitCode !== 0) {
    throw new Error(`the compiled pepys-api exited ${passkeys.exitCode} on passkeys`);
  }

  await checkFeedRoute(binDirectory, workDirectory);
} finally {
  await rm(workDirectory, { recursive: true, force: true });
}
