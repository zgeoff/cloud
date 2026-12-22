import { expect, test } from 'bun:test';
import { normalizeResticOutput } from './normalize-restic-output.ts';

test('it masks a snapshot ID at the start of a row and after snapshot', () => {
  const output = normalizeResticOutput(
    `a1b2c3d4  2020-01-06 10:00:00  atc-gateway  atc-gateway  /tmp/a
snapshot 0f1e2d3c saved\n`,
  );

  expect(output).toBe(
    `ID  2020-01-06 10:00:00  atc-gateway  atc-gateway  /tmp/a
snapshot ID saved\n`,
  );
});

test('it leaves hex that is not a snapshot ID alone', () => {
  const output = normalizeResticOutput(
    `deadbeef saved
abcdefg1  not hex
  a1b2c3d4  indented
a1b2c3d4e5  too long\n`,
  );

  expect(output).toBe(
    `deadbeef saved
abcdefg1  not hex
  a1b2c3d4  indented
a1b2c3d4e5  too long\n`,
  );
});

test('it masks a time from 2021 on with or without fractional seconds', () => {
  const output = normalizeResticOutput(
    `at 2026-10-07 12:34:56.123456789 +0000 UTC
at 2021-01-01 00:00:00 and 2099-12-31 23:59:59.5\n`,
  );

  expect(output).toBe(
    `at NOW +0000 UTC
at NOW and NOW\n`,
  );
});

test('it keeps a 2020 time and drops only zero fractional seconds', () => {
  const output = normalizeResticOutput(
    `at 2020-01-06 10:00:00.000000000 +0000 UTC
at 2020-01-06 11:00:00.5 +0000 UTC
at 2020-01-06 12:00:00 +0000 UTC\n`,
  );

  expect(output).toBe(
    `at 2020-01-06 10:00:00 +0000 UTC
at 2020-01-06 11:00:00.5 +0000 UTC
at 2020-01-06 12:00:00 +0000 UTC\n`,
  );
});

test('it masks sizes in bytes KiB and MiB', () => {
  const output = normalizeResticOutput(
    `Added to the repository: 1.5 MiB (700 B stored)
remaining:             5 blobs / 20.000 KiB
total: 3 GiB\n`,
  );

  expect(output).toBe(
    `Added to the repository: SIZE (SIZE stored)
remaining:             5 blobs / SIZE
total: 3 GiB\n`,
  );
});

test('it masks a duration after in and a progress lines elapsed time', () => {
  const output = normalizeResticOutput(
    `Summary: Restored 2 files/dirs (12 B) in 0:01
processed 1 files, 0 B in 12:03
[0:00] 100.00%  1 / 1 files deleted
[10:42] 100.00%  4 / 4 indexes processed\n`,
  );

  expect(output).toBe(
    `Summary: Restored 2 files/dirs (SIZE) in T
processed 1 files, SIZE in T
[T] 100.00%  1 / 1 files deleted
[T] 100.00%  4 / 4 indexes processed\n`,
  );
});

test('it masks the repository ID that init prints', () => {
  const output = normalizeResticOutput(
    `created restic repository 3f9c2a7b1e at /repo
a repository 3f9c2a7b1e at /repo\n`,
  );

  expect(output).toBe(
    `created restic repository ID at /repo
a repository 3f9c2a7b1e at /repo\n`,
  );
});

test('it masks the restores temp directory', () => {
  const output = normalizeResticOutput(
    `restoring snapshot 0f1e2d3c of [/tmp/snap] at 2020-01-06 10:00:00.000000000 +0000 UTC by @atc-gateway to /tmp/tmp.Ab12Cd\n`,
  );

  expect(output).toBe(
    `restoring snapshot ID of [/tmp/snap] at 2020-01-06 10:00:00 +0000 UTC by @atc-gateway to /tmp/tmp.X\n`,
  );
});
