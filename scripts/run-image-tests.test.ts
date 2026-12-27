import { expect, mock, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import type { RunImageTestsOptions } from './run-image-tests.ts';
import { runImageTests } from './run-image-tests.ts';
import type { StubAnswer, StubHandler } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import { createLoggedHandler } from './src/test-utils/create-logged-handler.ts';
import { findLoggedCommand } from './src/test-utils/find-logged-command.ts';
import { toShellArg } from './to-shell-arg.ts';

// A checkout with the pins, and the Dockerfile that the files context copies.
async function setupTest() {
  const directory = createTempDir('run-image-tests-').path;
  const repo = join(directory, 'repo');
  const scratch = join(directory, 'tmp');

  await mkdir(join(repo, 'images/files'), { recursive: true });
  await mkdir(join(repo, 'images/atc-gateway'), { recursive: true });
  await mkdir(join(repo, 'images/boxxy'), { recursive: true });
  await mkdir(scratch);
  await writeFile(join(repo, 'images/files/Dockerfile'), 'FROM scratch\n');

  await writeFile(
    join(repo, 'images/atc-gateway/versions.env'),
    'BASE_IMAGE=example/base:1\nRESTIC_IMAGE=example/restic:1\n',
  );

  await writeFile(join(repo, 'images/boxxy/versions.env'), 'BOXXY_BASE_IMAGE=example/bun:1\n');

  const pull = `bash ${join(import.meta.dir, 'pull-image.sh')} -i`;

  return {
    directory,
    repo,
    scratch,
    pull,

    // runs the tests with stand-ins that pass, less the answers a test gives by the start of a
    // command, and reads the build's folder as TMP
    run: async (
      given: Partial<RunImageTestsOptions>,
      answers: Readonly<Record<string, StubAnswer>> = {},
    ) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const known: Readonly<Record<string, StubAnswer>> = {
        'bun build --compile': {},
        [pull]: {},
        'docker build': {},
        'docker tag': {},
        'docker rmi': {},
        'env FILES_IMAGE=': {},
        ...answers,
      };

      const answerCall: StubHandler = (call) => {
        const line = call.argv.join(' ');

        // the longest start that matches, so a test can answer one pull apart from the others
        const start = Object.keys(known)
          .filter((prefix) => line.startsWith(prefix))
          .reduce((longest, prefix) => (prefix.length > longest.length ? prefix : longest), '');

        return known[start];
      };

      const runner = buildStubRunner(createLoggedHandler(answerCall), answerCall);

      const exitCode = await runImageTests({
        args: ['files'],
        repo,
        runID: '0123abcd',
        keepImageAs: '',
        tempDirectory: scratch,
        runAttached: runner.run,
        run: runner.run,
        printOut,
        printErr,
        ...given,
      });

      const work = new RegExp(`${join(scratch, 'tmp')}\\.[A-Za-z0-9]+`, 'gu');

      return {
        output: {
          exitCode,
          stdout: printOut.mock.calls.flat().join(''),
          stderr: printErr.mock.calls.flat().join(''),
        },
        calls: runner.calls.map((call) =>
          (findLoggedCommand(call.argv)?.argv ?? call.argv).join(' ').replaceAll(work, 'TMP'),
        ),
      };
    },
  };
}

test('it builds, tests and removes the files image in order', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({}, { 'env FILES_IMAGE=': { stdout: '1 pass\n' } });

  expect(result).toStrictEqual({
    output: { exitCode: 0, stdout: 'built cloud-files:test-0123abcd\n1 pass\n', stderr: '' },
    calls: [
      'bun build --compile --minify --target=bun-linux-x64 packages/files/main.ts --outfile TMP/context/files',
      `${ctx.pull} example/base:1`,
      'docker build -q --build-arg BASE_IMAGE=example/base:1 -t cloud-files:test-0123abcd TMP/context',
      `${ctx.pull} example/restic:1`,
      'env FILES_IMAGE=cloud-files:test-0123abcd FILES_RUN=0123abcd bun run test:images scripts/e2e/build-files-image.images.test.ts',
      'docker rmi -f cloud-files:test-0123abcd',
    ],
  });

  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it runs no test when the pull of an image the tests run fails, and removes the image', async () => {
  const ctx = await setupTest();

  const result = await ctx.run(
    {},
    {
      [`${ctx.pull} example/restic:1`]: {
        exitCode: 1,
        stderr: 'pull-image.sh: pull 3 of 4 of example/restic:1 failed; trying again in 60s\n',
      },
    },
  );

  expect(result).toStrictEqual({
    output: {
      exitCode: 1,
      stdout: 'built cloud-files:test-0123abcd\n',
      stderr: 'pull-image.sh: pull 3 of 4 of example/restic:1 failed; trying again in 60s\n',
    },
    calls: [
      'bun build --compile --minify --target=bun-linux-x64 packages/files/main.ts --outfile TMP/context/files',
      `${ctx.pull} example/base:1`,
      'docker build -q --build-arg BASE_IMAGE=example/base:1 -t cloud-files:test-0123abcd TMP/context',
      `${ctx.pull} example/restic:1`,
      'docker rmi -f cloud-files:test-0123abcd',
    ],
  });
});

test('it keeps the tested image under the name it is given before the tests run', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({ keepImageAs: 'cloud/files-image' });

  expect(result.calls.slice(3)).toStrictEqual([
    'docker tag cloud-files:test-0123abcd cloud/files-image',
    `${ctx.pull} example/restic:1`,
    'env FILES_IMAGE=cloud-files:test-0123abcd FILES_RUN=0123abcd bun run test:images scripts/e2e/build-files-image.images.test.ts',
    'docker rmi -f cloud-files:test-0123abcd',
  ]);
});

test('it prints the log of a failed docker build, tests nothing and removes the image', async () => {
  const ctx = await setupTest();

  const result = await ctx.run(
    {},
    {
      'bun build --compile': { stdout: 'compile files\n' },
      'docker build': { exitCode: 17, stderr: 'ERROR: no such base\n' },
    },
  );

  expect(result.output).toStrictEqual({
    exitCode: 1,
    stdout: 'FAIL the files image did not build\n    compile files\n    ERROR: no such base\n',
    stderr: '',
  });

  expect(result.calls.slice(3)).toStrictEqual(['docker rmi -f cloud-files:test-0123abcd']);
  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

// the pull script's output once all 4 pulls fail: docker 29.8.2's error (checked 2026-12-27) for a
// registry that refuses the connection, after each pull, and a notice between them
test('it prints the log of a failed pull of the base, builds nothing and removes the image', async () => {
  const ctx = await setupTest();

  const pullError =
    'Error response from daemon: failed to resolve reference "docker.io/example/base:1": failed to do ' +
    'request: Head "https://registry-1.docker.io/v2/example/base/manifests/1": dial tcp ' +
    '127.0.0.1:443: connect: connection refused';

  const log = [
    pullError,
    'pull-image.sh: pull 1 of 4 of example/base:1 failed; trying again in 10s',
    pullError,
    'pull-image.sh: pull 2 of 4 of example/base:1 failed; trying again in 30s',
    pullError,
    'pull-image.sh: pull 3 of 4 of example/base:1 failed; trying again in 60s',
    pullError,
  ];

  const result = await ctx.run({}, { [ctx.pull]: { exitCode: 1, stderr: `${log.join('\n')}\n` } });

  expect(result).toStrictEqual({
    output: {
      exitCode: 1,
      stdout: `FAIL the files image did not build\n${log.map((line) => `    ${line}\n`).join('')}`,
      stderr: '',
    },
    calls: [
      'bun build --compile --minify --target=bun-linux-x64 packages/files/main.ts --outfile TMP/context/files',
      `${ctx.pull} example/base:1`,
      'docker rmi -f cloud-files:test-0123abcd',
    ],
  });
});

test('it builds no image when the context fails, and prints why', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({ args: ['pepys'] });

  expect(result).toStrictEqual({
    output: {
      exitCode: 1,
      stdout:
        'FAIL the pepys image did not build\n    write-pepys-image-context: deploy/pepys is not installed: run bun install --frozen-lockfile there\n',
      stderr: '',
    },
    calls: ['docker rmi -f cloud-pepys:test-0123abcd'],
  });
});

test('it passes on the exit code of failed tests and removes the image', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({}, { 'env FILES_IMAGE=': { exitCode: 3, stderr: '1 fail\n' } });

  expect(result.output).toStrictEqual({
    exitCode: 3,
    stdout: 'built cloud-files:test-0123abcd\n',
    stderr: '1 fail\n',
  });

  expect(result.calls.at(-1)).toBe('docker rmi -f cloud-files:test-0123abcd');
  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});

test('it installs the boxxy server first and stops when that fails', async () => {
  const ctx = await setupTest();

  const result = await ctx.run(
    { args: ['boxxy'] },
    { 'bun install': { exitCode: 1, stderr: 'error: lockfile is frozen\n' } },
  );

  expect(result).toStrictEqual({
    output: { exitCode: 1, stdout: '', stderr: 'error: lockfile is frozen\n' },
    calls: ['bun install --frozen-lockfile'],
  });
});

test.each([
  { given: 'no image', args: [] },
  { given: 'an image it has no test for', args: ['toString'] },
  { given: 'two images', args: ['files', 'pepys'] },
])('it fails with its usage when given $given', async (row) => {
  const ctx = await setupTest();
  const result = await ctx.run({ args: row.args });

  expect(result).toStrictEqual({
    output: { exitCode: 2, stdout: '', stderr: 'usage: run-image-tests.ts boxxy|files|pepys\n' },
    calls: [],
  });
});

// the build runs on stand-ins, so the case needs neither Docker nor a compile
test('it removes the image and the build folder and ends by the signal on a Ctrl-C', async () => {
  const ctx = await setupTest();

  const bin = join(ctx.directory, 'bin');
  const started = join(ctx.directory, 'started');
  const removed = join(ctx.directory, 'removed');

  await mkdir(bin);

  await writeFile(
    join(bin, 'bun'),
    `#!/bin/sh\necho started > ${toShellArg(started)}\nexec sleep 30\n`,
    { mode: 0o755 },
  );

  await writeFile(join(bin, 'docker'), `#!/bin/sh\necho "$*" >> ${toShellArg(removed)}\n`, {
    mode: 0o755,
  });

  await using tests = Bun.spawn(
    [process.execPath, join(import.meta.dir, 'run-image-tests.ts'), 'files'],
    {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: ctx.directory, TMPDIR: ctx.scratch },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    },
  );

  await waitFor(() => {
    expect(existsSync(started)).toBeTrue();
  });

  process.kill(-tests.pid, 'SIGINT');

  const [stdout, stderr] = await Promise.all([
    tests.stdout.text(),
    tests.stderr.text(),
    tests.exited,
  ]);

  expect({ signal: tests.signalCode, stdout, stderr }).toStrictEqual({
    signal: 'SIGINT',
    stdout: '',
    stderr: '',
  });

  const calls = await readFile(removed, 'utf8');

  expect(calls).toMatch(/^rmi -f cloud-files:test-[0-9a-f]{8}\n$/u);
  expect(readdirSync(ctx.scratch)).toStrictEqual([]);
});
