import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubImpHost } from './src/test-utils/create-stub-imp-host.ts';

function setupTest() {
  const temp = createTempDir('check-impd-artifacts-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'check-impd-artifacts.sh'),
    commands: ['jq'],
  };
}

test('it passes when impd reports no bad artifact', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [{ args: [], stdout: '{"version":"8.21.0","artifacts":{"bad":[],"badCount":0}}\n' }],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '== impd reports no bad artifact\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz info; else impz info --json; fi'",
    ],
  ]);
});

test('it fails when impd predates the artifact check', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [{ args: [], stdout: '{"version":"8.20.0"}\n' }],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'impd 8.20.0 predates the artifact check, which impd 8.21.0 added\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz info; else impz info --json; fi'",
    ],
  ]);
});

test('it fails naming the one bad artifact', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"version":"8.21.0","artifacts":{"bad":[{"id":"img-01a2","kind":"image","name":"pv-base","parts":[{"part":"disk","problem":"missing"}]}],"badCount":1}}\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "impd's image pv-base has its disk missing\nre-add each image from its reference with `impz image add <ref> --name <name>` (docs/runbooks/restore-geoff-cloud.md, Roll impd's database back)\n",
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz info; else impz info --json; fi'",
    ],
  ]);
});

test('it names each artifact without a name by its id and gives the checkpoint hint', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"version":"8.21.0","artifacts":{"bad":[{"id":"ckp-07f3","kind":"checkpoint","name":null,"parts":[{"part":"disk","problem":"unreadable"}]},{"id":"slp-0a1b","kind":"sleep","name":null,"parts":[{"part":"disk","problem":"missing"}]}],"badCount":2}}\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "impd's checkpoint ckp-07f3 has its disk unreadable\nimpd's sleep slp-0a1b has its disk missing\ndelete each checkpoint whose disk is gone with `impz checkpoint rm <imp> <checkpoint>`, after `impz checkpoint unpin <imp> <checkpoint>` when it is pinned\n",
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz info; else impz info --json; fi'",
    ],
  ]);
});

test('it says how many more bad artifacts impd counts than it lists', async () => {
  const ctx = setupTest();

  // impd lists at most 50 of the artifacts it counts
  const numbers = Array.from({ length: 50 }, (_, index) => String(index).padStart(2, '0'));

  const bad = numbers.map((number) => ({
    id: `img-${number}`,
    kind: 'image',
    name: `img${number}`,
    parts: [{ part: 'disk', problem: 'missing' }],
  }));

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout: JSON.stringify({ version: '8.21.0', artifacts: { bad, badCount: 53 } }),
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: [
      ...numbers.map((number) => `impd's image img${number} has its disk missing`),
      'and 3 more bad artifacts that impd does not list',
      "re-add each image from its reference with `impz image add <ref> --name <name>` (docs/runbooks/restore-geoff-cloud.md, Roll impd's database back)\n",
    ].join('\n'),
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz info; else impz info --json; fi'",
    ],
  ]);
});

test('it stops with podman exit code when imp host is gone', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        exitCode: 125,
        stderr: 'Error: no container with name or ID "imp-host" found: no such container\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 125,
    stdout: '',
    stderr: 'Error: no container with name or ID "imp-host" found: no such container\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz info; else impz info --json; fi'",
    ],
  ]);
});

test('it prints its usage without a host', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', { answers: [] });

  const result = await runBashScript({ ...ctx, args: [], env: {} });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: check-impd-artifacts.sh <host>\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it prints its usage for an empty host and never calls ssh', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', { answers: [] });

  const result = await runBashScript({ ...ctx, args: [''], env: {} });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: check-impd-artifacts.sh <host>\n',
  });

  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it quotes a checkpoint name that holds a newline so its part stays on one line', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"version":"8.21.0","artifacts":{"bad":[{"id":"ckp-0c2d","kind":"checkpoint","name":"before\\nafter","parts":[{"part":"disk","problem":"missing"}]}],"badCount":1}}\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'impd\'s checkpoint "before\\nafter" has its disk missing\ndelete each checkpoint whose disk is gone with `impz checkpoint rm <imp> <checkpoint>`, after `impz checkpoint unpin <imp> <checkpoint>` when it is pinned\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz info; else impz info --json; fi'",
    ],
  ]);
});

test('it tells the operator to make a bad template again from an imp', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"version":"8.21.0","artifacts":{"bad":[{"id":"tpl-5e6f","kind":"template","name":"node-base","parts":[{"part":"disk","problem":"missing"}]}],"badCount":1}}\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "impd's template node-base has its disk missing\nremove each template with `impz image rm <name>` and make it again with `impz template create <imp> <name>`\n",
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      "podman exec imp-host sh -c 'if impz create --help > /dev/null 2>&1; then impz info; else impz info --json; fi'",
    ],
  ]);
});

test('it passes with an impz that refuses --json and prints JSON without it', async () => {
  const ctx = setupTest();

  createStubImpHost(ctx.stubDirectory, {
    impz: `create) exit 0 ;; info) [ "$#" = 1 ] || exit 2; echo '{"version":"9.0.0","artifacts":{"bad":[],"badCount":0}}' ;;`,
  });

  const result = await runBashScript({
    ...ctx,
    args: ['root@geoffcloud'],
    commands: [...ctx.commands, 'bash', 'sh'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '== impd reports no bad artifact\n',
    stderr: '',
  });
});
