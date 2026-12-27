import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import type { StubPullDockerOptions } from './create-stub-pull-docker.ts';
import { createStubPullDocker, formatStubPullError } from './create-stub-pull-docker.ts';
import { pullPinnedImage } from './pull-pinned-image.ts';

function setupTest() {
  const bin = join(createTempDir('pull-pinned-image-').path, 'bin');
  const image = `example.invalid/restic:1@sha256:${'b'.repeat(64)}`;

  createStubBin(bin, 'sleep');

  return {
    image,
    answerPulls: (options: Readonly<StubPullDockerOptions>) => createStubPullDocker(bin, options),
    pull: () => pullPinnedImage(image, { env: { PATH: `${bin}:/usr/bin:/bin` } }),
    readCalls: () => readStubCalls(bin).map((call) => [call.name, ...call.argv].join(' ')),
  };
}

test('it pulls a missing image through the retrying pull script', async () => {
  const ctx = setupTest();

  ctx.answerPulls({});

  await ctx.pull();

  expect(ctx.readCalls()).toStrictEqual([
    `docker image inspect --format {{.Id}} ${ctx.image}`,
    `docker pull --quiet ${ctx.image}`,
  ]);
});

test('it fails the test with the script s output once every pull fails', async () => {
  const ctx = setupTest();

  ctx.answerPulls({ failedPulls: { [ctx.image]: 4 } });

  await expect(ctx.pull()).rejects.toThrow(
    `pull 3 of 4 of ${ctx.image} failed; trying again in 60s\n${formatStubPullError(ctx.image)}\n`,
  );

  expect(ctx.readCalls().filter((call) => call.startsWith('docker pull'))).toHaveLength(4);
});
