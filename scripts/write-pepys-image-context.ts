// Writes the cloud-pepys image's build context: `bun scripts/write-pepys-image-context.ts <dir>`. Run
// it after `bun install --frozen-lockfile` in deploy/pepys, which installs the deployment's @pepys/*
// packages apart from the repo's workspaces.

import { constants } from 'node:fs';
import { access, copyFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { downloadPepysRelease } from './download-pepys-release.ts';
import { runAttachedOrExit } from './run-attached-or-exit.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import type { ImageContextOptions } from './types.ts';
import { withExitCode } from './with-exit-code.ts';
import { withHeldSignals } from './with-held-signals.ts';

// the fields of the deployment that the route check reads, since a plug-in's schemas do not
// serialize
const routeProjection = `
import { deployment } from "./deploy/pepys/deployment.ts";
const toPath = (path) => path === undefined ? undefined : {
  kind: path.kind, route: path.route, ignoredRoutes: path.ignoredRoutes, reach: path.reach,
  senderRoutes: path.senderRoutes?.map((senderRoute) => ({ route: senderRoute.route })),
  check: path.check === undefined ? undefined : { secretEnv: path.check.secretEnv }, env: path.env,
};
console.log(JSON.stringify({ plugins: deployment.plugins.map((plugin) => ({
  sources: plugin.sources.map((source) => ({ name: source.name, live: toPath(source.live),
    recovery: toPath(source.recovery), backfill: toPath(source.backfill), resync: toPath(source.resync) })),
})) }));
`;

// The context holds the pinned host binary, the deployment's consumer modules from `pepys build`,
// ingest and the API compiled for linux-x64, the pinned search model, and the image's Dockerfile.
export function writePepysImageContext(options: Readonly<ImageContextOptions>): Promise<number> {
  return withExitCode(options.printErr, async () => {
    const [directory = ''] = options.args;

    if (options.args.length !== 1 || directory === '') {
      options.printErr('usage: write-pepys-image-context.ts <dir>\n');

      return 2;
    }

    const deployment = join(options.repo, 'deploy/pepys');
    const pepys = join(deployment, 'node_modules/.bin/pepys');

    const isInstalled = await probeExecutable(pepys);

    if (!isInstalled) {
      options.printErr(
        'write-pepys-image-context: deploy/pepys is not installed: run bun install --frozen-lockfile there\n',
      );

      return 1;
    }

    const context = resolve(options.repo, directory);

    await mkdir(context, { recursive: true });
    await runRouteCheck(options);

    const downloaded = await downloadPepysRelease({
      ...options,
      args: [context],
      pinsPath: join(options.repo, 'images/pepys/versions.env'),
    });

    if (downloaded !== 0) {
      return downloaded;
    }

    await runAttachedOrExit(
      options,
      [pepys, 'build', 'deployment.ts', '--out', join(context, 'modules')],
      { cwd: deployment },
    );

    await runAttachedOrExit(options, ['bun', 'deploy/pepys/compile-entries.ts', context], {
      cwd: options.repo,
    });

    await runAttachedOrExit(options, [pepys, 'search-model', join(context, 'search-model')], {
      cwd: deployment,
    });

    await copyFile(join(options.repo, 'images/pepys/Dockerfile'), join(context, 'Dockerfile'));

    return 0;
  });
}

async function probeExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);

    return true;
  } catch {
    return false;
  }
}

// The route table must match the deployment's routes and variables before any build.
async function runRouteCheck(options: Readonly<ImageContextOptions>): Promise<void> {
  const projected = await runAttachedOrExit(options, ['bun', '-e', routeProjection], {
    cwd: options.repo,
    captureStdout: true,
  });

  await runAttachedOrExit(
    options,
    ['bun', 'scripts/check-pepys-routes.ts', 'deploy/pepys/ingest-routes.json'],
    { cwd: options.repo, stdin: projected.stdout },
  );
}

if (import.meta.main) {
  process.exitCode = await withHeldSignals(runAttachedProcess, (runAttached) =>
    writePepysImageContext({
      args: process.argv.slice(2),
      repo: join(import.meta.dir, '..'),
      tempDirectory: tmpdir(),
      runAttached,
      printOut: (text) => {
        process.stdout.write(text);
      },
      printErr: (text) => {
        process.stderr.write(text);
      },
    }),
  );
}
