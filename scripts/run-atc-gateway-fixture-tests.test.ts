import { expect, mock, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runATCGatewayFixtureTests } from './run-atc-gateway-fixture-tests.ts';
import type { StubCall } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { toShellArg } from './to-shell-arg.ts';

// A checkout with the real wrapper and the files it reads. The wrapper runs with stand-ins for bun and
// docker, and no gh on its PATH.
async function setupTest() {
  const directory = createTempDir('run-atc-gateway-fixture-tests-').path;
  const stubDirectory = join(directory, 'bin');
  const repo = join(directory, 'repo');
  const wrapper = 'scripts/src/test-utils/shell/with-fixture-images.sh';
  const wrapperTest = 'scripts/src/test-utils/shell/with-fixture-images.fixtures.test.ts';

  await mkdir(dirname(join(repo, wrapper)), { recursive: true });
  await mkdir(join(repo, 'images/atc-gateway'), { recursive: true });
  await mkdir(join(repo, 'packages/topology'), { recursive: true });
  await copyFile(join(import.meta.dir, '..', wrapper), join(repo, wrapper));
  await copyFile(join(import.meta.dir, 'pull-image.sh'), join(repo, 'scripts/pull-image.sh'));
  await writeFile(join(repo, 'images/atc-gateway/Dockerfile'), 'FROM scratch\n');
  await writeFile(join(repo, 'packages/topology/constants.json'), '{"atc":{"gatewayPort":4321}}');

  await writeFile(
    join(repo, 'images/atc-gateway/versions.env'),
    'BASE_IMAGE=example/base:1\nRESTIC_IMAGE=example/restic:1\n',
  );

  createStubBin(stubDirectory, 'docker', {
    // docker 29.8.2 prints a held image's ID for this inspect, checked 2026-12-26, so the pull
    // script pulls nothing
    script: `#!/bin/sh
case "$1" in
  image) echo sha256:${'a'.repeat(64)} ;;
  build | rmi) ;;
  *) echo "unexpected: docker $*" >&2; exit 97 ;;
esac
`,
  });

  const toStable = (text: string) =>
    text
      .replaceAll(/fixture-[0-9a-f]{8}/gu, 'fixture-RUN')
      .replaceAll(new RegExp(`${join(directory, 'tmp')}/[^/ ]+`, 'gu'), 'TMP');

  const runWrapper = (call: StubCall) =>
    runBashScript({
      tempDirectory: directory,
      stubDirectory,
      script: join(repo, wrapper),
      args: call.argv.slice(2),
      commands: ['bash', 'cp', 'dirname', 'jq', 'mkdir', 'mktemp', 'od', 'rm', 'sed', 'tr'],
      env: {},
      cwd: call.options.cwd ?? '',
    });

  return {
    repo,
    scratch: join(directory, 'tmp'),

    // runs the tests, of which the run that names the given file fails with exit code 3, and reads
    // the wrapper's random run ID as RUN and its folder as TMP
    run: async (failing: string) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      createStubBin(stubDirectory, 'bun', {
        script: `#!/bin/sh
case "$*" in
  *${toShellArg(failing)}*) echo '1 fail' >&2; exit 3 ;;
  "run test:images "* | "run test:fixtures "*) echo '1 pass' ;;
  ${toShellArg(join(repo, 'scripts/download-atc-release.ts'))}" "*) mkdir "$2" ;;
  *) echo "unexpected: bun $*" >&2; exit 97 ;;
esac
`,
      });

      const runner = buildStubRunner(
        (call) =>
          failing === wrapperTest && call.argv.join(' ') === `bun run test:fixtures ${failing}`
            ? { exitCode: 3, stderr: '1 fail\n' }
            : undefined,
        (call) =>
          call.argv.join(' ') === `bun run test:fixtures ${wrapperTest}`
            ? { stdout: '1 pass\n' }
            : undefined,
        (call) =>
          call.argv[0] === 'bash' && call.argv[1] === wrapper ? runWrapper(call) : undefined,
      );

      const exitCode = await runATCGatewayFixtureTests({
        repo,
        runAttached: runner.run,
        printOut,
        printErr,
      });

      return {
        output: {
          exitCode,
          stdout: toStable(printOut.mock.calls.flat().join('')),
          stderr: printErr.mock.calls.flat().join(''),
        },

        // the runner's own calls
        calls: runner.calls.map((call) => ({
          command: call.argv.join(' '),
          cwd: call.options.cwd,
        })),

        // the calls that the wrapper and its command make
        wrapped: readStubCalls(stubDirectory).map((call) =>
          toStable([call.name, ...call.argv].join(' ')),
        ),
      };
    },
  };
}

test('it tests the wrapper alone, then each test file on one build of the images', async () => {
  const ctx = await setupTest();
  const result = await ctx.run('no such file');

  expect(result).toStrictEqual({
    output: {
      exitCode: 0,
      stdout:
        '1 pass\nbuilt atc-gateway:fixture-RUN and atc-gateway-backup:fixture-RUN\n1 pass\n1 pass\n',
      stderr: '',
    },
    calls: [
      {
        command:
          'bun run test:fixtures scripts/src/test-utils/shell/with-fixture-images.fixtures.test.ts',
        cwd: ctx.repo,
      },
      {
        command:
          'bash scripts/src/test-utils/shell/with-fixture-images.sh bash -c bun run test:images scripts/e2e/build-atc-gateway-image.images.test.ts && bun run test:fixtures images/atc-gateway/backup/backup.fixtures.test.ts scripts/e2e/journey-atc-gateway-restore.fixtures.test.ts scripts/src/test-utils/run-backup.fixtures.test.ts scripts/src/test-utils/run-backup-shell.fixtures.test.ts scripts/src/test-utils/start-gateway.fixtures.test.ts scripts/src/test-utils/wait-for-ready.fixtures.test.ts',
        cwd: ctx.repo,
      },
    ],
    wrapped: [
      `bun ${ctx.repo}/scripts/download-atc-release.ts TMP/context`,
      'docker image inspect --format {{.Id}} example/base:1',
      'docker image inspect --format {{.Id}} example/restic:1',
      'docker build -q --build-arg BASE_IMAGE=example/base:1 --build-arg GATEWAY_PORT=4321 -t atc-gateway:fixture-RUN TMP/context',
      `docker build -q --build-arg RESTIC_IMAGE=example/restic:1 -t atc-gateway-backup:fixture-RUN ${ctx.repo}/images/atc-gateway/backup`,
      'bun run test:images scripts/e2e/build-atc-gateway-image.images.test.ts',
      'bun run test:fixtures images/atc-gateway/backup/backup.fixtures.test.ts scripts/e2e/journey-atc-gateway-restore.fixtures.test.ts scripts/src/test-utils/run-backup.fixtures.test.ts scripts/src/test-utils/run-backup-shell.fixtures.test.ts scripts/src/test-utils/start-gateway.fixtures.test.ts scripts/src/test-utils/wait-for-ready.fixtures.test.ts',
      'docker rmi -f atc-gateway:fixture-RUN atc-gateway-backup:fixture-RUN cloud/atc-gateway-image cloud/atc-gateway-backup-image',
    ],
  });
});

test('it builds nothing when the wrapper fails its own tests', async () => {
  const ctx = await setupTest();
  const result = await ctx.run('scripts/src/test-utils/shell/with-fixture-images.fixtures.test.ts');

  expect(result).toStrictEqual({
    output: { exitCode: 3, stdout: '', stderr: '1 fail\n' },
    calls: [
      {
        command:
          'bun run test:fixtures scripts/src/test-utils/shell/with-fixture-images.fixtures.test.ts',
        cwd: ctx.repo,
      },
    ],
    wrapped: [],
  });
});

test('it skips the later tests and removes the images when the image test fails', async () => {
  const ctx = await setupTest();
  const result = await ctx.run('scripts/e2e/build-atc-gateway-image.images.test.ts');

  expect(result).toStrictEqual({
    output: {
      exitCode: 3,
      stdout: '1 pass\nbuilt atc-gateway:fixture-RUN and atc-gateway-backup:fixture-RUN\n',
      stderr: '1 fail\n',
    },
    calls: [
      {
        command:
          'bun run test:fixtures scripts/src/test-utils/shell/with-fixture-images.fixtures.test.ts',
        cwd: ctx.repo,
      },
      {
        command:
          'bash scripts/src/test-utils/shell/with-fixture-images.sh bash -c bun run test:images scripts/e2e/build-atc-gateway-image.images.test.ts && bun run test:fixtures images/atc-gateway/backup/backup.fixtures.test.ts scripts/e2e/journey-atc-gateway-restore.fixtures.test.ts scripts/src/test-utils/run-backup.fixtures.test.ts scripts/src/test-utils/run-backup-shell.fixtures.test.ts scripts/src/test-utils/start-gateway.fixtures.test.ts scripts/src/test-utils/wait-for-ready.fixtures.test.ts',
        cwd: ctx.repo,
      },
    ],
    wrapped: [
      `bun ${ctx.repo}/scripts/download-atc-release.ts TMP/context`,
      'docker image inspect --format {{.Id}} example/base:1',
      'docker image inspect --format {{.Id}} example/restic:1',
      'docker build -q --build-arg BASE_IMAGE=example/base:1 --build-arg GATEWAY_PORT=4321 -t atc-gateway:fixture-RUN TMP/context',
      `docker build -q --build-arg RESTIC_IMAGE=example/restic:1 -t atc-gateway-backup:fixture-RUN ${ctx.repo}/images/atc-gateway/backup`,
      'bun run test:images scripts/e2e/build-atc-gateway-image.images.test.ts',
      'docker rmi -f atc-gateway:fixture-RUN atc-gateway-backup:fixture-RUN cloud/atc-gateway-image cloud/atc-gateway-backup-image',
    ],
  });

  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});
