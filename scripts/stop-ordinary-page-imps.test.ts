import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubImpHost } from './src/test-utils/create-stub-imp-host.ts';
import { createStubLoopbackSsh } from './src/test-utils/create-stub-loopback-ssh.ts';

function setupTest() {
  const temp = createTempDir('stop-ordinary-page-imps-');
  const to = ['-o', 'BatchMode=yes', 'root@geoffcloud'];

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'stop-ordinary-page-imps.sh'),
    commands: ['jq', 'awk', 'sort'],

    // the two remote commands every mode runs, and the one that stops an imp
    list: [
      ...to,
      "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz list --builders; else impz ls --json --builders; fi'",
    ],
    pages: [
      ...to,
      String.raw`podman exec imp-host sh -c 'cd /var/lib/imp/imps && for d in *; do s=4K; v=4K; grep -qs "\"hugePages\": \"2M\"" "$d/snapshot/meta.json" && s=2M; grep -qs "\"hugePages\": \"2M\"" "$d/vm.json" && v=2M; echo "$d $s $v"; done'`,
    ],
    stop: (name: string) => [...to, `podman exec imp-host impz stop ${name}`],
  };
}

test('it stops each imp on 4 kib pages in sorted order and leaves the rest', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"sleeping"},{"id":"imp_2","name":"anvil","state":"running"},{"id":"imp_3","name":"lantern","state":"sleeping"},{"id":"imp_4","name":"quill","state":"running"},{"id":"imp_5","name":"barrow","state":"stopped"}]\n',
      },
      {
        args: ctx.pages,
        stdout: 'imp_1 4K 4K\nimp_2 4K 4K\nimp_3 2M 2M\nimp_4 2M 2M\nimp_5 4K 4K\n',
      },
      { args: ctx.stop('anvil') },
      { args: ctx.stop('teapot') },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      '== stop order on root@geoffcloud: anvil, teapot\n== stop anvil: its running guest is on 4 KiB pages\n== stop teapot: its sleeping guest is on 4 KiB pages\n== stopped 2 imps; each keeps its disk and needs a cold boot at its next use\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['ssh', ...ctx.list],
    ['ssh', ...ctx.pages],
    ['ssh', ...ctx.stop('anvil')],
    ['ssh', ...ctx.stop('teapot')],
  ]);
});

test('it leaves a sleeping imp whose snapshot file a wake removed when its vm file says 2 mib', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"sleeping"},{"id":"imp_2","name":"anvil","state":"running"}]\n',
      },
      { args: ctx.pages, stdout: 'imp_1 4K 2M\nimp_2 2M 4K\n' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '== no imp on root@geoffcloud is on 4 KiB pages\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['ssh', ...ctx.list],
    ['ssh', ...ctx.pages],
  ]);
});

test('it stops the imps imp stop order names first in that order', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"sleeping"},{"id":"imp_2","name":"anvil","state":"running"},{"id":"imp_3","name":"lantern","state":"sleeping"},{"id":"imp_4","name":"quill","state":"sleeping"}]\n',
      },
      { args: ctx.pages, stdout: 'imp_1 4K 4K\nimp_2 4K 4K\nimp_3 2M 4K\nimp_4 4K 4K\n' },
      { args: ctx.stop('quill') },
      { args: ctx.stop('teapot') },
      { args: ctx.stop('anvil') },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['root@geoffcloud'],
    env: { IMP_STOP_ORDER: 'quill,lantern ghost teapot,quill' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      '== stop order on root@geoffcloud: quill, teapot, anvil\n== stop quill: its sleeping guest is on 4 KiB pages\n== stop teapot: its sleeping guest is on 4 KiB pages\n== stop anvil: its running guest is on 4 KiB pages\n== stopped 3 imps; each keeps its disk and needs a cold boot at its next use\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['ssh', ...ctx.list],
    ['ssh', ...ctx.pages],
    ['ssh', ...ctx.stop('quill')],
    ['ssh', ...ctx.stop('teapot')],
    ['ssh', ...ctx.stop('anvil')],
  ]);
});

test('it stops the imps imp stop last names last in that order', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"sleeping"},{"id":"imp_2","name":"anvil","state":"running"},{"id":"imp_3","name":"lantern","state":"sleeping"},{"id":"imp_4","name":"quill","state":"sleeping"},{"id":"imp_5","name":"barrow","state":"sleeping"}]\n',
      },
      {
        args: ctx.pages,
        stdout: 'imp_1 4K 4K\nimp_2 4K 4K\nimp_3 2M 4K\nimp_4 4K 4K\nimp_5 4K 4K\n',
      },
      { args: ctx.stop('barrow') },
      { args: ctx.stop('quill') },
      { args: ctx.stop('teapot') },
      { args: ctx.stop('anvil') },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['root@geoffcloud'],
    env: { IMP_STOP_ORDER: 'barrow', IMP_STOP_LAST: 'teapot,lantern ghost anvil barrow,teapot' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      '== stop order on root@geoffcloud: barrow, quill, teapot, anvil\n== stop barrow: its sleeping guest is on 4 KiB pages\n== stop quill: its sleeping guest is on 4 KiB pages\n== stop teapot: its sleeping guest is on 4 KiB pages\n== stop anvil: its running guest is on 4 KiB pages\n== stopped 4 imps; each keeps its disk and needs a cold boot at its next use\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['ssh', ...ctx.list],
    ['ssh', ...ctx.pages],
    ['ssh', ...ctx.stop('barrow')],
    ['ssh', ...ctx.stop('quill')],
    ['ssh', ...ctx.stop('teapot')],
    ['ssh', ...ctx.stop('anvil')],
  ]);
});

test('it prints the stop order and stops nothing with plan', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"sleeping"},{"id":"imp_2","name":"anvil","state":"running"}]\n',
      },
      { args: ctx.pages, stdout: 'imp_1 4K 4K\nimp_2 4K 4K\n' },
    ],
  });

  const result = await runBashScript({
    ...ctx,
    args: ['--plan', 'root@geoffcloud'],
    env: { IMP_STOP_LAST: 'anvil' },
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      '== stop order on root@geoffcloud: teapot, anvil\n== would stop teapot: its sleeping guest is on 4 KiB pages\n== would stop anvil: its running guest is on 4 KiB pages\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['ssh', ...ctx.list],
    ['ssh', ...ctx.pages],
  ]);
});

test('it fails naming each imp on 4 kib pages with check', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"sleeping"},{"id":"imp_2","name":"anvil","state":"running"}]\n',
      },
      { args: ctx.pages, stdout: 'imp_1 4K 4K\nimp_2 2M 2M\n' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['--check', 'root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '== stop order on root@geoffcloud: teapot\n',
    stderr:
      'imp teapot: its sleeping guest is on 4 KiB pages\nstop each with `bash scripts/stop-ordinary-page-imps.sh <host>`, so its next boot can take the pool\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['ssh', ...ctx.list],
    ['ssh', ...ctx.pages],
  ]);
});

test('it stops nothing and fails naming each image builder on 4 kib pages', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"sleeping","kind":"user"},{"id":"imp_2","name":"imp-build-k7m2q9xw","state":"running","kind":"builder"},{"id":"imp_3","name":"imp-build-p4t8r3zn","state":"running","kind":"builder"}]\n',
      },
      { args: ctx.pages, stdout: 'imp_1 4K 4K\nimp_2 4K 4K\nimp_3 4K 2M\n' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'image builder imp-build-k7m2q9xw: its running guest is on 4 KiB pages, and impz stop does not take a builder\nwait for each build to end, then run this again\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['ssh', ...ctx.list],
    ['ssh', ...ctx.pages],
  ]);
});

test('it fails check naming an image builder on 4 kib pages when no other imp is', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"running","kind":"user"},{"id":"imp_2","name":"imp-build-k7m2q9xw","state":"running","kind":"builder"}]\n',
      },
      { args: ctx.pages, stdout: 'imp_1 2M 2M\nimp_2 4K 4K\n' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['--check', 'root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'image builder imp-build-k7m2q9xw: its running guest is on 4 KiB pages, and impz stop does not take a builder\nwait for each build to end, then run this again\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['ssh', ...ctx.list],
    ['ssh', ...ctx.pages],
  ]);
});

test('it passes check when every guest is on 2 mib pages', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: ctx.list,
        stdout:
          '[{"id":"imp_1","name":"teapot","state":"sleeping"},{"id":"imp_2","name":"anvil","state":"running"},{"id":"imp_3","name":"quill","state":"stopped"}]\n',
      },
      { args: ctx.pages, stdout: 'imp_1 2M 2M\nimp_2 4K 2M\nimp_3 4K 4K\n' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['--check', 'root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '== no imp on root@geoffcloud is on 4 KiB pages\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['ssh', ...ctx.list],
    ['ssh', ...ctx.pages],
  ]);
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
  ).toStrictEqual([['ssh', ...ctx.list.with(2, 'ssh://root@127.0.0.1:1')]]);
});

test.each([
  [
    'before it has create',
    `ls) echo '[{"id":"imp_2","name":"anvil","state":"running"}]' ;; stop) ;;`,
    ['create --help', 'ls --json --builders', 'stop anvil'],
  ],
  [
    'once it has create',
    `create) ;; list) echo '[{"id":"imp_2","name":"anvil","state":"running"}]' ;; stop) ;;`,
    ['create --help', 'list --builders', 'stop anvil'],
  ],
])(
  'it lists and stops the imps of an impz %s',
  async (_label: string, impz: string, calls: readonly string[]) => {
    const ctx = setupTest();
    const host = createStubImpHost(ctx.stubDirectory, { impz, pages: 'imp_2 4K 4K\n' });

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'bash', 'sh', 'cat'],
      args: ['root@geoffcloud'],
      env: {},
    });

    expect({ result, calls: host.readImpzCalls() }).toStrictEqual({
      result: {
        exitCode: 0,
        stdout:
          '== stop order on root@geoffcloud: anvil\n== stop anvil: its running guest is on 4 KiB pages\n== stopped 1 imps; each keeps its disk and needs a cold boot at its next use\n',
        stderr: '',
      },
      calls,
    });
  },
);

test.each([
  ['before it has create', 'ls) echo "impz: refused" >&2; exit 1 ;;', 'impz: refused\n'],
  [
    'once it has create',
    `create) ;; list) echo '{"error":{"kind":"refused","message":"refused"}}' >&2; exit 1 ;;`,
    '{"error":{"kind":"refused","message":"refused"}}\n',
  ],
])(
  'it stops with the refused listing of an impz %s',
  async (_label: string, impz: string, stderr: string) => {
    const ctx = setupTest();

    createStubImpHost(ctx.stubDirectory, { impz });

    const result = await runBashScript({
      ...ctx,
      commands: [...ctx.commands, 'bash', 'sh', 'cat'],
      args: ['root@geoffcloud'],
      env: {},
    });

    expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr });
  },
);
