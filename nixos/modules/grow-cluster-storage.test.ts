import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

// OpenZFS 2.4.4, zfs list -Hp and zfs create -nP on a mirrored pool, 2026-12-28.
function setupTest(used: number, available: number) {
  const volume = 'tank/cloud/rancher';
  const device = `/dev/zvol/${volume}`;
  const temp = createTempDir('grow-cluster-storage-');
  const stubDirectory = join(temp.path, 'bin');

  createStubBin(stubDirectory, 'readlink', {
    answers: [{ args: ['-e', device], stdout: '/dev/zd8\n' }],
  });

  createStubBin(stubDirectory, 'blockdev', {
    answers: [{ args: ['--getsize64', device], stdout: '107374182400\n' }],
  });

  createStubBin(stubDirectory, 'dumpe2fs', {
    answers: [{ args: ['-h', device], stdout: 'Block count: 26214400\nBlock size: 4096\n' }],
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
        stdout: '107374182400\t0\t109055836160\t109055836160\t16384\t1\n',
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
      { args: ['list', '-Hp', '-o', 'used,avail', 'tank/imp'], stdout: `${used}\t${available}\n` },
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
  const ctx = setupTest(row.used * 1024 ** 3, row.available * 1024 ** 3);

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
