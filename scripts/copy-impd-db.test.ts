import { expect, test } from 'bun:test';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLoopbackSsh } from './src/test-utils/create-stub-loopback-ssh.ts';

async function setupTest() {
  const temp = createTempDir('copy-impd-db-');
  const scripts = join(temp.path, 'scripts');

  await mkdir(scripts, { recursive: true });
  await mkdir(join(temp.path, 'packages', 'topology'), { recursive: true });

  await Promise.all(
    ['copy-impd-db.sh', 'print-geoffcloud-address.sh', 'switch-target.sh'].map((name) =>
      copyFile(join(import.meta.dir, name), join(scripts, name)),
    ),
  );

  await writeFile(
    join(temp.path, 'packages', 'topology', 'constants.json'),
    '{"tailnet":{"nodes":{"geoffcloud":{"address":"100.64.0.7"},"geoffcloudHome":{"address":"100.64.0.8"}}}}\n',
  );

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),

    // run by its bare name, which the usage error carries
    cwd: scripts,
    script: 'copy-impd-db.sh',
    commands: ['bash', 'dirname', 'jq'],

    // input the script must not send on to the host
    stdin: 'not for the host\n',
  };
}

test('it sends the copy to geoffcloud with the label and prints the hosts report', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          'path /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000/imp.sqlite\nsizeBytes 73728\nlastMigration 0002_tokens\nimpVersion 0.29.0\ncreatedAt 2026-10-08T12:00:00Z\nintegrity ok\nimage ghcr.io/zgeoff/imp-host:0.29.0@sha256:9b1f6c3e0a4d7f2b8c5e1a6d3f0b9c2e7a4d1f8b5c2e9a6d3f0c7b4e1a8d5f2b\ncopy: /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000 (73728 bytes, mode 600)\n',
      },
    ],
    recordStdin: true,
  });

  const result = await runBashScript({ ...ctx, args: ['imp-0.29.0-pre-0.30.0'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'path /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000/imp.sqlite\nsizeBytes 73728\nlastMigration 0002_tokens\nimpVersion 0.29.0\ncreatedAt 2026-10-08T12:00:00Z\nintegrity ok\nimage ghcr.io/zgeoff/imp-host:0.29.0@sha256:9b1f6c3e0a4d7f2b8c5e1a6d3f0b9c2e7a4d1f8b5c2e9a6d3f0c7b4e1a8d5f2b\ncopy: /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000 (73728 bytes, mode 600)\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    {
      name: 'ssh',
      argv: ['-o', 'BatchMode=yes', 'root@100.64.0.7', 'copy-impd-db-host imp-0.29.0-pre-0.30.0'],
      stdin: '',
    },
  ]);
});

test('it sends the copy to the host IMPD DB HOST names', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          'path /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000/imp.sqlite\nsizeBytes 73728\nlastMigration 0002_tokens\nimpVersion 0.29.0\ncreatedAt 2026-10-08T12:00:00Z\nintegrity ok\nimage ghcr.io/zgeoff/imp-host:0.29.0@sha256:9b1f6c3e0a4d7f2b8c5e1a6d3f0b9c2e7a4d1f8b5c2e9a6d3f0c7b4e1a8d5f2b\ncopy: /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000 (73728 bytes, mode 600)\n',
      },
    ],
    recordStdin: true,
  });

  const result = await runBashScript({
    ...ctx,
    args: ['imp-0.29.0-pre-0.30.0'],
    env: { IMPD_DB_HOST: 'root@imp-staging' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'path /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000/imp.sqlite\nsizeBytes 73728\nlastMigration 0002_tokens\nimpVersion 0.29.0\ncreatedAt 2026-10-08T12:00:00Z\nintegrity ok\nimage ghcr.io/zgeoff/imp-host:0.29.0@sha256:9b1f6c3e0a4d7f2b8c5e1a6d3f0b9c2e7a4d1f8b5c2e9a6d3f0c7b4e1a8d5f2b\ncopy: /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000 (73728 bytes, mode 600)\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    {
      name: 'ssh',
      argv: ['-o', 'BatchMode=yes', 'root@imp-staging', 'copy-impd-db-host imp-0.29.0-pre-0.30.0'],
      stdin: '',
    },
  ]);
});

test('it exits 1 with the hosts report when the copy fails its integrity check', async () => {
  const ctx = await setupTest();

  // the real sqlite3's report on a damaged index, as nixos/checks/impd-restore.nix checks it
  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        exitCode: 1,
        stdout:
          'path /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000/imp.sqlite\nsizeBytes 73728\nlastMigration 0002_tokens\nimpVersion 0.29.0\ncreatedAt 2026-10-08T12:00:00Z\nintegrity wrong # of entries in index sqlite_autoindex_imps_1; row 1 missing from index sqlite_autoindex_imps_1; row 2 missing from index sqlite_autoindex_imps_1; row 3 missing from index sqlite_autoindex_imps_1\nimage ghcr.io/zgeoff/imp-host:0.29.0@sha256:9b1f6c3e0a4d7f2b8c5e1a6d3f0b9c2e7a4d1f8b5c2e9a6d3f0c7b4e1a8d5f2b\ncopy: /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000 (73728 bytes, mode 600)\n',
      },
    ],
    recordStdin: true,
  });

  const result = await runBashScript({ ...ctx, args: ['imp-0.29.0-pre-0.30.0'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout:
      'path /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000/imp.sqlite\nsizeBytes 73728\nlastMigration 0002_tokens\nimpVersion 0.29.0\ncreatedAt 2026-10-08T12:00:00Z\nintegrity wrong # of entries in index sqlite_autoindex_imps_1; row 1 missing from index sqlite_autoindex_imps_1; row 2 missing from index sqlite_autoindex_imps_1; row 3 missing from index sqlite_autoindex_imps_1\nimage ghcr.io/zgeoff/imp-host:0.29.0@sha256:9b1f6c3e0a4d7f2b8c5e1a6d3f0b9c2e7a4d1f8b5c2e9a6d3f0c7b4e1a8d5f2b\ncopy: /root/imp-db-backups/imp-0.29.0-pre-0.30.0-20261008T120000 (73728 bytes, mode 600)\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    {
      name: 'ssh',
      argv: ['-o', 'BatchMode=yes', 'root@100.64.0.7', 'copy-impd-db-host imp-0.29.0-pre-0.30.0'],
      stdin: '',
    },
  ]);
});

test('it exits 125 with podmans error when imp host is not running', async () => {
  const ctx = await setupTest();

  // podman 5's line and exit for a container that does not exist
  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        exitCode: 125,
        stderr: 'Error: no container with name or ID "imp-host" found: no such container\n',
      },
    ],
    recordStdin: true,
  });

  const result = await runBashScript({ ...ctx, args: ['imp-0.29.0-pre-0.30.0'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 125,
    stdout: '',
    stderr: 'Error: no container with name or ID "imp-host" found: no such container\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      name: call.name,
      argv: call.argv,
      stdin: call.stdin,
    })),
  ).toStrictEqual([
    {
      name: 'ssh',
      argv: ['-o', 'BatchMode=yes', 'root@100.64.0.7', 'copy-impd-db-host imp-0.29.0-pre-0.30.0'],
      stdin: '',
    },
  ]);
});

test('it fails with ssh exit 255 when the host refuses the connection', async () => {
  const ctx = await setupTest();

  createStubLoopbackSsh(ctx.stubDirectory);

  const result = await runBashScript({
    ...ctx,
    args: ['imp-0.29.0-pre-0.30.0'],
    env: { IMPD_DB_HOST: 'ssh://root@127.0.0.1:1' },
  });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr: 'ssh: connect to host 127.0.0.1 port 1: Connection refused\r\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'ssh://root@127.0.0.1:1',
      'copy-impd-db-host imp-0.29.0-pre-0.30.0',
    ],
  ]);
});

test('it stops with exit 1 and its usage before any call when no label is given', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', { answers: [] });

  const result = await runBashScript({ ...ctx, args: [], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'copy-impd-db.sh: line 22: 1: usage: copy-impd-db.sh <label>, such as imp-0.29.0-pre-0.30.0\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it stops with exit 1 before any call when the label holds another character', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', { answers: [] });

  const result = await runBashScript({ ...ctx, args: ['../imp 0.29'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "the label may hold only letters, digits, '.', '_' and '-'\n",
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test("it copies the home server's database, whose backups folder is no mount point", async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', { answers: [{ args: [], stdout: 'copied\n' }] });

  const result = await runBashScript({
    ...ctx,
    args: ['pre-1234abc'],
    env: { SWITCH_TARGET: 'geoffcloud-home' },
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'copied\n', stderr: '' });

  expect(readStubCalls(ctx.stubDirectory).map((call) => call.argv)).toStrictEqual([
    [
      '-o',
      'BatchMode=yes',
      'root@100.64.0.8',
      'COPY_IMPD_DB_ALLOW_UNMOUNTED=1 copy-impd-db-host pre-1234abc',
    ],
  ]);
});
