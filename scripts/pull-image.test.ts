import { expect, onTestFinished, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createStubBin, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLoopbackDocker } from './src/test-utils/create-stub-loopback-docker.ts';
import { toShellArg } from './to-shell-arg.ts';

// what the stand-in docker's `image inspect` finds: docker 29.8.2 (checked 2026-12-26) prints the ID
// of a held image, and exits 1 with "No such image" for a missing one
type Inspect = 'held' | 'missing';

function setupTest() {
  const temp = createTempDir('pull-image-');
  const stubDirectory = join(temp.path, 'bin');
  const log = join(temp.path, 'calls');

  // an image other than the pin, so a helper that read the pin in place of its argument fails
  const digest = `sha256:${'a'.repeat(64)}`;
  const image = `example.invalid/nix:1.0@${digest}`;

  // the registry's error from the pull that failed in Main run 51911535596 on 2026-12-26; any text
  // will do, because the script passes docker's error through unchanged
  const pullError = `docker: unknown: failed to copy: httpReadSeeker: failed open: unexpected status from GET request to https://registry-1.docker.io/v2/example.invalid/nix/blobs/sha256:971d76ab5fcf5c2cb45d2a2c65b5d67d529ef62414495508a06afab19796a7c1: 502 Bad Gateway`;

  // docker 29.8.2 printed the image's digest as its ID, checked 2026-12-26
  const inspectLines: Readonly<Record<Inspect, string>> = {
    held: `echo ${toShellArg(digest)}; exit 0`,
    missing: 'echo "Error response from daemon: No such image: $5" >&2; exit 1',
  };

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'pull-image.sh'),
    args: ['-i', image],
    commands: ['grep'],
    env: {},
    image,
    pullError,

    // each failed pull exits with its own number, so a test can tell which pull's status the
    // script exits with
    writeStubs: (inspect: Inspect, failedPulls: number) => {
      createStubBin(stubDirectory, 'docker', {
        script: [
          '#!/bin/bash',
          `echo "docker $*" >> ${toShellArg(log)}`,
          'case "$1 $2" in',
          `"image inspect") ${inspectLines[inspect]} ;;`,
          `"pull --quiet") pulls=$(grep -c '^docker pull' ${toShellArg(log)})`,
          `  if [ "$pulls" -le ${failedPulls} ]; then echo ${toShellArg(pullError)} >&2; exit "$pulls"; fi`,
          '  echo "$3"; exit 0 ;;',
          '*) echo "unexpected: docker $*" >&2; exit 97 ;;',
          'esac',
          '',
        ].join('\n'),
      });

      createStubBin(stubDirectory, 'sleep', {
        script: `#!/bin/sh\necho "sleep $*" >> ${toShellArg(log)}\n`,
      });
    },

    readCalls: () => readFileSync(log, 'utf8').split('\n').slice(0, -1),
  };
}

test('it pulls nothing when docker already holds the image', async () => {
  const ctx = setupTest();

  ctx.writeStubs('held', 0);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(ctx.readCalls()).toStrictEqual([`docker image inspect --format {{.Id}} ${ctx.image}`]);
});

test('it pulls the image it is given when docker does not hold it', async () => {
  const ctx = setupTest();

  ctx.writeStubs('missing', 0);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(ctx.readCalls()).toStrictEqual([
    `docker image inspect --format {{.Id}} ${ctx.image}`,
    `docker pull --quiet ${ctx.image}`,
  ]);
});

test('it pulls again after a pull the registry fails', async () => {
  const ctx = setupTest();

  ctx.writeStubs('missing', 2);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: [
      ctx.pullError,
      `pull-image.sh: pull 1 of 4 of ${ctx.image} failed; trying again in 10s`,
      ctx.pullError,
      `pull-image.sh: pull 2 of 4 of ${ctx.image} failed; trying again in 30s`,
      '',
    ].join('\n'),
  });

  expect(ctx.readCalls()).toStrictEqual([
    `docker image inspect --format {{.Id}} ${ctx.image}`,
    `docker pull --quiet ${ctx.image}`,
    'sleep 10',
    `docker pull --quiet ${ctx.image}`,
    'sleep 30',
    `docker pull --quiet ${ctx.image}`,
  ]);
});

test('it exits with the last pull s status once 4 pulls fail', async () => {
  const ctx = setupTest();

  ctx.writeStubs('missing', 4);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 4,
    stdout: '',
    stderr: [
      ctx.pullError,
      `pull-image.sh: pull 1 of 4 of ${ctx.image} failed; trying again in 10s`,
      ctx.pullError,
      `pull-image.sh: pull 2 of 4 of ${ctx.image} failed; trying again in 30s`,
      ctx.pullError,
      `pull-image.sh: pull 3 of 4 of ${ctx.image} failed; trying again in 60s`,
      ctx.pullError,
      '',
    ].join('\n'),
  });

  expect(ctx.readCalls()).toStrictEqual([
    `docker image inspect --format {{.Id}} ${ctx.image}`,
    `docker pull --quiet ${ctx.image}`,
    'sleep 10',
    `docker pull --quiet ${ctx.image}`,
    'sleep 30',
    `docker pull --quiet ${ctx.image}`,
    'sleep 60',
    `docker pull --quiet ${ctx.image}`,
  ]);
});

// The pull's script stand-in records its pid and its runtime's pid, whose parent is the pull
// script, and blocks; the test then sends the pull script the SIGTERM that a cancelled caller sends
test('it stops the pull in progress when it gets a SIGTERM', async () => {
  const ctx = setupTest();
  const pids = join(ctx.tempDirectory, 'pids');

  createStubBin(ctx.stubDirectory, 'docker', {
    script: [
      '#!/bin/bash',
      'case "$1 $2" in',
      '"image inspect") echo "Error response from daemon: No such image: $5" >&2; exit 1 ;;',
      `"pull --quiet") echo "$$ $PPID" > ${toShellArg(pids)}; exec sleep 30 ;;`,
      'esac',
      '',
    ].join('\n'),
  });

  const running = runBashScript({ ...ctx, commands: ['sleep'] });

  const [pull = 0, runtime = 0] = await waitFor(() =>
    readFileSync(pids, 'utf8').trim().split(' ').map(Number),
  );

  // the fourth field of /proc/<pid>/stat is the parent's pid
  const script = Number(readFileSync(`/proc/${runtime}/stat`, 'utf8').split(' ')[3]);

  process.kill(script, 'SIGTERM');

  const result = await running;

  expect(result.exitCode).toBe(143);

  await waitFor(
    () => {
      expect(() => process.kill(pull, 0)).toThrow();
    },
    { label: 'the pull to stop' },
  );
});

// bash reads BASH_ENV before the script, and its DEBUG trap runs before each command, functions
// included under set -T. The trap sends the script its SIGTERM before the first command after the
// pull starts, which is the moment between the fork and the read of `$!`, and writes the pull's pid.
test('it stops the pull when the SIGTERM lands as the pull starts', async () => {
  const ctx = setupTest();
  const pids = join(ctx.tempDirectory, 'pids');
  const bashEnv = join(ctx.tempDirectory, 'bash-env.sh');

  writeFileSync(
    bashEnv,
    [
      'set -T',
      `trap 'if [ -z "\${signalled:-}" ] && [ -n "$(jobs -p)" ]; then signalled=1; jobs -p > ${toShellArg(pids)}; kill -TERM $$; fi' DEBUG`,
      '',
    ].join('\n'),
  );

  createStubBin(ctx.stubDirectory, 'docker', {
    script: [
      '#!/bin/bash',
      'case "$1 $2" in',
      '"image inspect") echo "Error response from daemon: No such image: $5" >&2; exit 1 ;;',
      '"pull --quiet") exec sleep 30 ;;',
      'esac',
      '',
    ].join('\n'),
  });

  const result = await runBashScript({ ...ctx, commands: ['sleep'], env: { BASH_ENV: bashEnv } });

  expect(result.exitCode).toBe(143);

  const pull = Number(readFileSync(pids, 'utf8').trim());

  await waitFor(
    () => {
      expect(() => process.kill(pull, 0)).toThrow();
    },
    { label: 'the pull to stop' },
  );
});

test('it pulls nothing and fails with docker s error when no daemon answers its socket', async () => {
  const ctx = setupTest();

  // the socket sits in its own folder under /tmp, because a path past the 107 bytes of sun_path
  // makes docker 29.7.2 panic or print another error, and a long TMPDIR would pass that
  const sockets = mkdtempSync('/tmp/pull-docker-');

  onTestFinished(() => {
    rmSync(sockets, { recursive: true, force: true });
  });

  // the real docker CLI, which refuses a pull, so a pull would show in the error
  createStubLoopbackDocker(ctx.stubDirectory, sockets);

  const socket = join(sockets, 'docker.sock');

  const result = await runBashScript({ ...ctx, env: { DOCKER_HOST: `unix://${socket}` } });

  // docker 28 words the error as its daemon client always has, and 29.8.2 as it did on 2026-12-26
  expect(result).toBeOneOf([
    {
      exitCode: 1,
      stdout: '',
      stderr: `Cannot connect to the Docker daemon at unix://${socket}. Is the docker daemon running?\n`,
    },
    {
      exitCode: 1,
      stdout: '',
      stderr: `failed to connect to the docker API at unix://${socket}; check if the path is correct and if the daemon is running: dial unix ${socket}: connect: no such file or directory\n`,
    },
  ]);
});

test.each([
  { args: [] },
  { args: ['-i'] },
  { args: ['-i', ''] },
  { args: ['-x', 'example.invalid/nix:1.0'] },
  { args: ['-i', 'example.invalid/nix:1.0', 'extra'] },
])('it fails with its usage when given $args', async (row) => {
  const ctx = setupTest();

  ctx.writeStubs('held', 0);

  const result = await runBashScript({ ...ctx, args: row.args });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: pull-image.sh -i <image>\n',
  });
});
