import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStubBin, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { toShellArg } from './to-shell-arg.ts';

// what the stand-in docker's `image inspect` finds: docker 29.8.2 (checked 2026-12-26) prints the ID
// of a held image, exits 1 with "No such image" for a missing one, and exits 1 with this error when
// no daemon answers its socket
type Inspect = 'held' | 'missing' | 'unreachable';

async function setupTest() {
  const unreachable =
    'failed to connect to the docker API at unix:///run/docker.sock; check if the path is correct and if the daemon is running: dial unix /run/docker.sock: connect: no such file or directory';

  const temp = createTempDir('pull-nix-image-');
  const stubDirectory = join(temp.path, 'bin');
  const log = join(temp.path, 'calls');

  const pin = await Bun.file(join(import.meta.dir, 'nix-image.sh')).text();

  const image = pin.split("NIX_IMAGE='")[1]?.split("'")[0] ?? '';
  const repository = image.split(':')[0] ?? '';

  // docker 29.8.2 printed the pinned digest as the held image's ID, checked 2026-12-26
  const imageID = image.split('@')[1] ?? '';

  // the registry's error from the pull that failed in Main run 51911535596 on 2026-12-26; any text
  // will do, because the script passes docker's error through unchanged
  const pullError = `docker: unknown: failed to copy: httpReadSeeker: failed open: unexpected status from GET request to https://registry-1.docker.io/v2/${repository}/blobs/sha256:971d76ab5fcf5c2cb45d2a2c65b5d67d529ef62414495508a06afab19796a7c1: 502 Bad Gateway`;

  const inspectLines: Readonly<Record<Inspect, string>> = {
    held: `echo ${toShellArg(imageID)}; exit 0`,
    missing: 'echo "Error response from daemon: No such image: $5" >&2; exit 1',
    unreachable: `echo ${toShellArg(unreachable)} >&2; exit 1`,
  };

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'pull-nix-image.sh'),
    args: [image],
    commands: ['grep'],
    env: {},
    image,
    pullError,
    unreachable,

    // a docker whose look for the image finds what the test names, and that fails its first pulls,
    // and a sleep that takes no time; both log each call
    writeStubs: (inspect: Inspect, failedPulls: number) => {
      createStubBin(stubDirectory, 'docker', {
        script: [
          '#!/bin/bash',
          `echo "docker $*" >> ${toShellArg(log)}`,
          'case "$1 $2" in',
          `"image inspect") ${inspectLines[inspect]} ;;`,
          `"pull --quiet") pulls=$(grep -c '^docker pull' ${toShellArg(log)})`,
          `  if [ "$pulls" -le ${failedPulls} ]; then echo ${toShellArg(pullError)} >&2; exit 1; fi`,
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
  const ctx = await setupTest();

  ctx.writeStubs('held', 0);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
  expect(ctx.readCalls()).toStrictEqual([`docker image inspect --format {{.Id}} ${ctx.image}`]);
});

test('it pulls the pinned image when docker does not hold it', async () => {
  const ctx = await setupTest();

  ctx.writeStubs('missing', 0);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(ctx.readCalls()).toStrictEqual([
    `docker image inspect --format {{.Id}} ${ctx.image}`,
    `docker pull --quiet ${ctx.image}`,
  ]);
});

test('it pulls again after a pull the registry fails', async () => {
  const ctx = await setupTest();

  ctx.writeStubs('missing', 2);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: [
      ctx.pullError,
      `pull-nix-image.sh: pull 1 of 4 of ${ctx.image} failed; trying again in 10s`,
      ctx.pullError,
      `pull-nix-image.sh: pull 2 of 4 of ${ctx.image} failed; trying again in 30s`,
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

test('it fails with the last pull once 4 pulls fail', async () => {
  const ctx = await setupTest();

  ctx.writeStubs('missing', 4);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: [
      ctx.pullError,
      `pull-nix-image.sh: pull 1 of 4 of ${ctx.image} failed; trying again in 10s`,
      ctx.pullError,
      `pull-nix-image.sh: pull 2 of 4 of ${ctx.image} failed; trying again in 30s`,
      ctx.pullError,
      `pull-nix-image.sh: pull 3 of 4 of ${ctx.image} failed; trying again in 60s`,
      ctx.pullError,
      '',
    ].join('\n'),
  });

  expect(ctx.readCalls().filter((call) => call.startsWith('docker pull'))).toHaveLength(4);
});

test('it pulls nothing and fails with docker s error when docker cannot answer', async () => {
  const ctx = await setupTest();

  ctx.writeStubs('unreachable', 0);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: `${ctx.unreachable}\n` });
  expect(ctx.readCalls()).toStrictEqual([`docker image inspect --format {{.Id}} ${ctx.image}`]);
});

test.each([{ args: [] }, { args: [''] }, { args: ['one', 'two'] }])(
  'it fails with its usage when given $args',
  async (row) => {
    const ctx = await setupTest();

    ctx.writeStubs('held', 0);

    const result = await runBashScript({ ...ctx, args: row.args });

    expect(result).toStrictEqual({
      exitCode: 2,
      stdout: '',
      stderr: 'usage: pull-nix-image.sh <image>\n',
    });
  },
);
