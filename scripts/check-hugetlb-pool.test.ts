import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLoopbackSsh } from './src/test-utils/create-stub-loopback-ssh.ts';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

function setupTest() {
  const temp = createTempDir('check-hugetlb-pool-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'check-hugetlb-pool.sh'),
    commands: [],

    // the one remote command the check runs
    query: String.raw`sysctl -n vm.nr_hugepages; sed -n 's/^vm\.nr_hugepages=//p' /etc/sysctl.d/60-nixos.conf`,
  };
}

test('it passes when the host reserved its whole pool', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [{ args: [], stdout: '6144\n6144\n' }],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '== root@geoffcloud reserved its whole hugetlb pool: 6144 pages\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['ssh', '-o', 'BatchMode=yes', 'root@geoffcloud', ctx.query]]);
});

test('it passes when the system configures no pool', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [{ args: [], stdout: '0\n' }],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '== root@geoffcloud configures no hugetlb pool\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['ssh', '-o', 'BatchMode=yes', 'root@geoffcloud', ctx.query]]);
});

test('it fails naming both counts when the pool is short', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [{ args: [], stdout: '4100\n6144\n' }],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'root@geoffcloud reserved 4100 of its 6144 hugetlb pages, so impd refuses each boot and wake past them; reboot the host, which reserves the whole pool early in boot, then switch again\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['ssh', '-o', 'BatchMode=yes', 'root@geoffcloud', ctx.query]]);
});

test('it fails naming both counts when one is not a number', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [{ args: [], stdout: '6144\n6144 # pool\n' }],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "root@geoffcloud reports '6144' reserved and '6144 # pool' configured hugetlb pages, which are not both numbers\n",
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['ssh', '-o', 'BatchMode=yes', 'root@geoffcloud', ctx.query]]);
});

test('it stops with ssh s exit code when the host refuses the connection', async () => {
  const ctx = setupTest();

  createStubLoopbackSsh(ctx.stubDirectory);

  const result = await runBashScript({ ...ctx, args: ['ssh://root@127.0.0.1:1'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: '',
    stderr: 'ssh: connect to host 127.0.0.1 port 1: Connection refused\r\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([['ssh', '-o', 'BatchMode=yes', 'ssh://root@127.0.0.1:1', ctx.query]]);
});
