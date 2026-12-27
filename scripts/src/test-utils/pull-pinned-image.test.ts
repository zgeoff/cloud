import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { toShellArg } from '../../to-shell-arg.ts';
import { pullPinnedImage } from './pull-pinned-image.ts';

// docker and sleep stand in on PATH; the image is missing, and each pull runs the given shell
function setupTest(pull: string) {
  const temp = createTempDir('pull-pinned-image-');
  const bin = join(temp.path, 'bin');
  const log = join(temp.path, 'calls');
  const image = `example.invalid/restic:1@sha256:${'b'.repeat(64)}`;

  // docker 29.8.2's answer for an image the daemon lacks, checked 2026-12-26
  createStubBin(bin, 'docker', {
    script: [
      '#!/bin/sh',
      `echo "docker $*" >> ${toShellArg(log)}`,
      'case "$1 $2" in',
      '"image inspect") echo "Error response from daemon: No such image: $5" >&2; exit 1 ;;',
      `"pull --quiet") ${pull} ;;`,
      'esac',
      '',
    ].join('\n'),
  });

  createStubBin(bin, 'sleep', { script: `#!/bin/sh\necho "sleep $*" >> ${toShellArg(log)}\n` });

  return {
    image,
    pull: () => pullPinnedImage(image, { env: { PATH: `${bin}:/usr/bin:/bin` } }),
    readCalls: () => readFileSync(log, 'utf8').split('\n').slice(0, -1),
  };
}

test('it pulls a missing image through the retrying pull script', async () => {
  const ctx = setupTest('echo "$3"');

  await ctx.pull();

  expect(ctx.readCalls()).toStrictEqual([
    `docker image inspect --format {{.Id}} ${ctx.image}`,
    `docker pull --quiet ${ctx.image}`,
  ]);
});

test('it fails the test with the script s output once every pull fails', async () => {
  // docker 29.8.2's error for a pull whose request fails, checked 2026-12-27, with the timeout of
  // Main run 52049451390
  const digest = `sha256:${'b'.repeat(64)}`;

  const error =
    `Error response from daemon: failed to resolve reference "example.invalid/restic:1@${digest}": ` +
    `failed to do request: Head "https://example.invalid/v2/restic/manifests/${digest}": ` +
    'dial tcp 184.195.94.126:443: i/o timeout';

  const ctx = setupTest(`echo ${toShellArg(error)} >&2; exit 1`);

  await expect(ctx.pull()).rejects.toThrow(
    `pull 3 of 4 of ${ctx.image} failed; trying again in 60s\n${error}\n`,
  );

  expect(ctx.readCalls().filter((call) => call.startsWith('docker pull'))).toHaveLength(4);
});
