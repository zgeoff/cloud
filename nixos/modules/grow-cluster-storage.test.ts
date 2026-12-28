import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

// OpenZFS 2.4.4, zfs list -Hp and zfs create -nP on a mirrored pool, 2026-12-28.
function setupTest(
  state: Readonly<{
    size: number;
    reservation: number;
    refreservation: number;
    used: number;
    filesystem: number;
    guestsUsed: number;
    guestsFree: number;
  }>,
) {
  const volume = 'tank/cloud/rancher';
  const device = `/dev/zvol/${volume}`;
  const temp = createTempDir('grow-cluster-storage-');
  const stubDirectory = join(temp.path, 'bin');

  createStubBin(stubDirectory, 'readlink', {
    answers: [{ args: ['-e', device], stdout: '/dev/zd8\n' }],
  });

  createStubBin(stubDirectory, 'blockdev', {
    answers: [{ args: ['--getsize64', device], stdout: `${state.size}\n` }],
  });

  createStubBin(stubDirectory, 'dumpe2fs', {
    answers: [
      {
        args: ['-h', device],
        stdout: `Block count: ${state.filesystem / 4096}\nBlock size: 4096\n`,
      },
    ],
  });

  createStubBin(stubDirectory, 'zpool', {
    answers: [{ args: ['list', '-Ho', 'health', 'tank'], stdout: 'ONLINE\n' }],
  });

  createStubBin(stubDirectory, 'zfs', {
    answers: [
      {
        args: [
          'list',
          '-Hp',
          '-o',
          'volsize,reservation,refreservation,used,volblocksize,copies',
          volume,
        ],
        stdout: `${state.size}\t${state.reservation}\t${state.refreservation}\t${state.used}\t16384\t1\n`,
      },
      {
        args: [
          'create',
          '-nP',
          '-V',
          '150323855360',
          '-b',
          '16384',
          '-o',
          'copies=1',
          `${volume}-size-probe`,
        ],
        stdout: 'property\trefreservation\t152677122048\n',
      },
      {
        args: ['list', '-Hp', '-o', 'used,avail', 'tank/imp'],
        stdout: `${state.guestsUsed}\t${state.guestsFree}\n`,
      },
      { args: ['set', 'reservation=152677122048', volume], stdout: '' },
      { args: ['set', 'refreservation=none', volume], stdout: '' },
      {
        args: ['list', '-Hp', '-o', 'volsize,reservation,refreservation', volume],
        stdout: '150323855360\t152677122048\t0\n',
      },
    ],
  });

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'grow-cluster-storage.sh'),
    commands: ['awk'],
    args: [],
    env: { MINIMUM_GIB: '140', EVICT_HIGH: '79' },
  };
}

test.each([
  {
    source: '/dev/zd9 ext4 rw,relatime',
    used: 150,
    available: 90,
    reason: 'expected /dev/zd8 ext4, found /dev/zd9 ext4',
  },
  {
    source: '/dev/zd8 ext4 ro,relatime',
    used: 150,
    available: 90,
    reason: 'the filesystem is not mounted read-write',
  },
  {
    source: '/dev/zd8 ext4 rw,relatime',
    used: 150,
    available: 69,
    reason: 'too little guest space for a builder',
  },
  {
    source: '/dev/zd8 ext4 rw,relatime',
    used: 60,
    available: 90,
    reason: 'image eviction starts too late for a builder',
  },
])('it refuses growth before writing when $reason', async (row) => {
  const ctx = setupTest({
    size: 107_374_182_400,
    reservation: 0,
    refreservation: 109_055_836_160,
    used: 109_055_836_160,
    filesystem: 107_374_182_400,
    guestsUsed: row.used * 1024 ** 3,
    guestsFree: row.available * 1024 ** 3,
  });

  createStubBin(ctx.stubDirectory, 'findmnt', {
    answers: [
      {
        args: ['-rn', '-o', 'SOURCE,FSTYPE,VFS-OPTIONS', '--mountpoint', '/var/lib/rancher'],
        stdout: `${row.source}\n`,
      },
    ],
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: `Cannot grow tank/cloud/rancher: ${row.reason}\n`,
  });

  expect(
    readStubCalls(ctx.stubDirectory).filter(
      (call) => call.name === 'zfs' && call.argv[0] === 'set',
    ),
  ).toStrictEqual([]);
});

test('it holds the space with a reservation before it drops the refreservation, however full the pool is', async () => {
  const ctx = setupTest({
    size: 150_323_855_360,
    reservation: 0,
    refreservation: 152_677_122_048,
    used: 152_677_122_048,
    filesystem: 150_323_855_360,
    guestsUsed: 161_061_273_600,
    guestsFree: 5_368_709_120,
  });

  createStubBin(ctx.stubDirectory, 'findmnt', {
    answers: [
      {
        args: ['-rn', '-o', 'SOURCE,FSTYPE,VFS-OPTIONS', '--mountpoint', '/var/lib/rancher'],
        stdout: '/dev/zd8 ext4 rw,relatime\n',
      },
    ],
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'tank/cloud/rancher and its filesystem now hold 150323855360 bytes\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory)
      .filter((call) => call.name === 'zfs' && call.argv[0] === 'set')
      .map((call) => call.argv),
  ).toStrictEqual([
    ['set', 'reservation=152677122048', 'tank/cloud/rancher'],
    ['set', 'refreservation=none', 'tank/cloud/rancher'],
  ]);
});

test('it refuses to finish an interrupted growth once guests lack the space for a builder', async () => {
  const ctx = setupTest({
    size: 150_323_855_360,
    reservation: 152_677_122_048,
    refreservation: 0,
    used: 66_602_172_416,
    filesystem: 107_374_182_400,
    guestsUsed: 161_061_273_600,
    guestsFree: 5_368_709_120,
  });

  createStubBin(ctx.stubDirectory, 'findmnt', {
    answers: [
      {
        args: ['-rn', '-o', 'SOURCE,FSTYPE,VFS-OPTIONS', '--mountpoint', '/var/lib/rancher'],
        stdout: '/dev/zd8 ext4 rw,relatime\n',
      },
    ],
  });

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'Cannot grow tank/cloud/rancher: too little guest space for a builder\n',
  });
});
