// Builds an image, tests it and removes it, after `bun install`:
// `bun scripts/run-image-tests.ts boxxy|files|pepys`. The pepys image also needs an install in
// deploy/pepys, zig and wasm-tools on PATH, and GH_TOKEN, for `pepys build` and the pinned release.

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPullImageArgv } from './build-pull-image-argv.ts';
import { readVersionPin } from './read-version-pin.ts';
import type { AttachedIO } from './run-attached-or-exit.ts';
import { runAttachedOrExit } from './run-attached-or-exit.ts';
import { runAttachedProcess } from './run-attached-process.ts';
import type { Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';
import { createRunID } from './src/test-utils/create-run-id.ts';
import type { ImageContextOptions } from './types.ts';
import { withBuiltImages } from './with-built-images.ts';
import { withExitCode } from './with-exit-code.ts';
import { withHeldSignals } from './with-held-signals.ts';
import { writeBoxxyImageContext } from './write-boxxy-image-context.ts';
import { writeFilesImageContext } from './write-files-image-context.ts';
import { writePepysImageContext } from './write-pepys-image-context.ts';

export interface RunImageTestsOptions extends AttachedIO {
  readonly args: readonly string[];
  readonly repo: string;

  // names the image, so two runs on one Docker daemon never share a name
  readonly runID: string;

  // KEEP_IMAGE_AS, a name that keeps the tested image, so a later step pushes the bytes that the
  // tests ran against; empty keeps none
  readonly keepImageAs: string;

  // the folder that holds the build's folder
  readonly tempDirectory: string;

  // removes the image after the tests
  readonly run: Runner;
}

interface TestedImage {
  // what the image's variables start with: <prefix>_IMAGE and <prefix>_RUN
  readonly prefix: string;

  // the pin of the image's base, and of each image that the tests run, which the runner pulls
  // before the tests, so their retries count against no case's time limit
  readonly pinsPath: string;
  readonly basePin: string;
  readonly testImagePins: readonly string[];

  // a folder whose own install the tests need
  readonly install?: string;
  readonly writeContext: (options: Readonly<ImageContextOptions>) => Promise<number>;
  readonly tests: readonly string[];
}

const testedImages: Readonly<Record<string, TestedImage>> = {
  boxxy: {
    prefix: 'BOXXY',
    pinsPath: 'images/boxxy/versions.env',
    basePin: 'BOXXY_BASE_IMAGE',
    testImagePins: [],

    // the test helpers there write the deployment that the tests put
    install: 'deploy/boxxy',
    writeContext: writeBoxxyImageContext,
    tests: [
      'scripts/e2e/build-boxxy-image.images.test.ts',
      'scripts/src/test-utils/start-stub-github-token-api.images.test.ts',
    ],
  },
  files: {
    prefix: 'FILES',
    pinsPath: 'images/atc-gateway/versions.env',
    basePin: 'BASE_IMAGE',

    // the tests chown and list each volume in the restic image, which has a shell
    testImagePins: ['RESTIC_IMAGE'],
    writeContext: writeFilesImageContext,
    tests: ['scripts/e2e/build-files-image.images.test.ts'],
  },
  pepys: {
    prefix: 'PEPYS',
    pinsPath: 'images/atc-gateway/versions.env',
    basePin: 'BASE_IMAGE',
    testImagePins: [],
    writeContext: writePepysImageContext,
    tests: ['scripts/e2e/build-pepys-image.images.test.ts'],
  },
};

export function runImageTests(options: Readonly<RunImageTestsOptions>): Promise<number> {
  return withExitCode(options.printErr, async () => {
    const [name = ''] = options.args;
    const tested = Object.hasOwn(testedImages, name) ? testedImages[name] : undefined;

    if (options.args.length !== 1 || tested === undefined) {
      options.printErr(`usage: run-image-tests.ts ${Object.keys(testedImages).join('|')}\n`);

      return 2;
    }

    if (tested.install !== undefined) {
      await runAttachedOrExit(options, ['bun', 'install', '--frozen-lockfile'], {
        cwd: join(options.repo, tested.install),
      });
    }

    const pinsPath = join(options.repo, tested.pinsPath);

    const base = await readVersionPin(pinsPath, tested.basePin);

    const testImages = await Promise.all(
      tested.testImagePins.map((pin) => readVersionPin(pinsPath, pin)),
    );

    const image = `cloud-${name}:test-${options.runID}`;

    return withBuiltImages(
      {
        ...options,
        images: [image],
        failure: `FAIL the ${name} image did not build`,
        runBuild: async (io, context) => {
          const written = await tested.writeContext({
            ...io,
            args: [context],
            repo: options.repo,
            tempDirectory: options.tempDirectory,
          });

          if (written !== 0) {
            return written;
          }

          // a pull that the registry fails is tried again, where the build would fail on it
          const pulled = await io.runAttached(buildPullImageArgv(base));

          if (pulled.exitCode !== 0) {
            return pulled.exitCode;
          }

          const built = await io.runAttached([
            'docker',
            'build',
            '-q',
            '--build-arg',
            `BASE_IMAGE=${base}`,
            '-t',
            image,
            context,
          ]);

          return built.exitCode;
        },
      },
      () => runTests(options, tested, image, testImages),
    );
  });
}

async function runTests(
  options: Readonly<RunImageTestsOptions>,
  tested: TestedImage,
  image: string,
  testImages: readonly string[],
): Promise<number> {
  options.printOut(`built ${image}\n`);

  if (options.keepImageAs !== '') {
    await runAttachedOrExit(options, ['docker', 'tag', image, options.keepImageAs]);
  }

  for (const testImage of testImages) {
    await runAttachedOrExit(options, buildPullImageArgv(testImage));
  }

  await runAttachedOrExit(
    options,
    [
      'env',
      `${tested.prefix}_IMAGE=${image}`,
      `${tested.prefix}_RUN=${options.runID}`,
      'bun',
      'run',
      'test:images',
      ...tested.tests,
    ],
    { cwd: options.repo },
  );

  return 0;
}

if (import.meta.main) {
  process.exitCode = await withHeldSignals(runAttachedProcess, (runAttached) =>
    runImageTests({
      args: process.argv.slice(2),
      repo: join(import.meta.dir, '..'),
      runID: createRunID(),
      keepImageAs: process.env['KEEP_IMAGE_AS'] ?? '',
      tempDirectory: tmpdir(),
      runAttached,
      run: runProcess,
      printOut: (text) => {
        process.stdout.write(text);
      },
      printErr: (text) => {
        process.stderr.write(text);
      },
    }),
  );
}
