import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from '../../../scripts/src/test-utils/run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('setup-swap-');
  const script = join(temp.path, 'run.sh');

  // the service's own shebang is sh, which CI's runner links to dash, as the guest's /bin/sh is
  await writeFile(script, 'exec sh "$@"\n');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script,
    service: join(import.meta.dir, 'setup-swap.sh'),
    commands: ['sh'],
    env: {},
  };
}

test('it picks 2048 mib for the free space of a 32 gib imp', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: [ctx.service, '--size-for', '31457280'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '2048\n', stderr: '' });
});

test('it picks a quarter of the free space when that is under 2048 mib', async () => {
  const ctx = await setupTest();

  // 6144 MiB free
  const result = await runBashScript({ ...ctx, args: [ctx.service, '--size-for', '6291456'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '1536\n', stderr: '' });
});

test('it leaves 2048 mib free when that is the tightest bound', async () => {
  const ctx = await setupTest();

  // 2560 MiB free: a quarter is 640 MiB, and 512 MiB leaves 2048 MiB
  const result = await runBashScript({ ...ctx, args: [ctx.service, '--size-for', '2621440'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '512\n', stderr: '' });
});

test('it picks 256 mib at the floor', async () => {
  const ctx = await setupTest();

  // 2304 MiB free: 256 MiB leaves 2048 MiB
  const result = await runBashScript({ ...ctx, args: [ctx.service, '--size-for', '2359296'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '256\n', stderr: '' });
});

test('it picks no swapfile under the floor', async () => {
  const ctx = await setupTest();

  // 2303 MiB free: 255 MiB would leave 2048 MiB
  const result = await runBashScript({ ...ctx, args: [ctx.service, '--size-for', '2358272'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '0\n', stderr: '' });
});

test('it picks no swapfile when less than 2048 mib is free', async () => {
  const ctx = await setupTest();

  // 1024 MiB free
  const result = await runBashScript({ ...ctx, args: [ctx.service, '--size-for', '1048576'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '0\n', stderr: '' });
});

test('it keeps 2048 mib free for every free space up to 64 gib', async () => {
  const ctx = await setupTest();

  // the script's settings and sizing function, the lines from `set -eu` to its argument parse, so
  // one shell sizes every free space instead of starting sh once for each. The free spaces are
  // every 16 MiB from 0 to 64 GiB, plus each MiB around the floor and the 2048 MiB cap
  await writeFile(
    ctx.script,
    [
      `sed -n '/^set -eu$/,/^case /p' "$1" | sed '$d' > size-for.sh`,
      `exec sh -c '. ./size-for.sh; for free in "$@"; do printf "%s " "$free"; size_for $((free * 1024)); done' sh $(seq 0 16 65536) $(seq 2296 2312) $(seq 8184 8200)`,
      '',
    ].join('\n'),
  );

  const result = await runBashScript({
    ...ctx,
    args: [ctx.service],
    commands: ['sh', 'sed', 'seq'],
  });

  const sizes = result.stdout
    .trimEnd()
    .split('\n')
    .map((line) => line.split(' ').map(Number));

  // a size off the bounds, a skip when 256 MiB fits every bound, or a swapfile when it does not
  const violations = sizes.filter(
    ([free = 0, size = -1]) =>
      !(
        (size === 0 && free < 2304) ||
        (size >= 256 && size <= 2048 && size <= Math.floor(free / 4) && free - size >= 2048)
      ),
  );

  expect({ exitCode: result.exitCode, stderr: result.stderr, violations }).toStrictEqual({
    exitCode: 0,
    stderr: '',
    violations: [],
  });

  expect(sizes).toHaveLength(4131);
});

test('it refuses a free space that is not a whole number', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: [ctx.service, '--size-for', '2g'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'setup-swap: --size-for takes the free space in KiB, a whole number\n',
  });
});

test('it refuses an unknown argument', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx, args: [ctx.service, '--size', '2048'] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: setup-swap [--size-for <free KiB>]\n',
  });
});
