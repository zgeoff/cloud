import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createStubBin, readStubCalls, runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

function setupTest() {
  const temp = createTempDir('check-nixie-ready-');
  const stubDirectory = join(temp.path, 'bin');

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script: join(import.meta.dir, 'check-nixie-ready.sh'),
    commands: ['mktemp', 'rm', 'seq', 'jq', 'tail'],

    // the pause between tries, recorded and returning at once
    sleep: createStubBin(stubDirectory, 'sleep'),
  };
}

test('it passes at once when every part is ready', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true},"model":{"isReady":true}}}\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '== nixie ready: store, imp_host, model\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory)
      .filter((call) => call.name !== 'sleep' && call.name !== 'timeout')
      .map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      'k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health',
    ],
  ]);

  expect(ctx.sleep.readCalls()).toStrictEqual([]);
});

test('it passes naming each advisory part that is not ready', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true},"model":{"isReady":true}},"advisory":{"conversation_turns":{"isReady":false,"reason":"the last 3 turns failed"}}}\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      '== nixie ready: store, imp_host, model\n== nixie advisory not ready: conversation_turns: the last 3 turns failed\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory)
      .filter((call) => call.name !== 'sleep' && call.name !== 'timeout')
      .map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      'k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health',
    ],
  ]);

  expect(ctx.sleep.readCalls()).toStrictEqual([]);
});

test('it pauses 10 seconds after each try that is not ready', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"status":"unready","parts":{"store":{"isReady":true},"imp_host":{"isReady":false,"reason":"impd 4.0.0 refuses imp client 3.2.1"},"model":{"isReady":false,"reason":"the check took longer than 2000 ms"}}}\n',
        exitCode: 1,
        stderr: 'command terminated with exit code 1\n',
      },
      {
        args: [],
        stdout:
          '{"status":"unready","parts":{"store":{"isReady":true},"imp_host":{"isReady":false,"reason":"impd 4.0.0 refuses imp client 3.2.1"},"model":{"isReady":false,"reason":"the check took longer than 2000 ms"}}}\n',
        exitCode: 1,
        stderr: 'command terminated with exit code 1\n',
      },
      {
        args: [],
        stdout:
          '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true},"model":{"isReady":true}}}\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '== nixie ready: store, imp_host, model\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory)
      .filter((call) => call.name !== 'sleep' && call.name !== 'timeout')
      .map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual(
    Array.from({ length: 3 }, () => [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      'k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health',
    ]),
  );

  expect(ctx.sleep.readCalls().map((call) => call.argv)).toStrictEqual(
    Array.from({ length: 2 }, () => ['10']),
  );
});

test('it fails after 30 tries naming each part that is not ready', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"status":"unready","parts":{"store":{"isReady":true},"imp_host":{"isReady":false,"reason":"impd 4.0.0 refuses imp client 3.2.1"},"model":{"isReady":false,"reason":"the check took longer than 2000 ms"}}}\n',
        exitCode: 1,
        stderr: 'command terminated with exit code 1\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'nixie is not ready after 30 tries: imp_host: impd 4.0.0 refuses imp client 3.2.1; model: the check took longer than 2000 ms\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory)
      .filter((call) => call.name !== 'sleep' && call.name !== 'timeout')
      .map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual(
    Array.from({ length: 30 }, () => [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      'k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health',
    ]),
  );

  expect(ctx.sleep.readCalls().map((call) => call.argv)).toStrictEqual(
    Array.from({ length: 29 }, () => ['10']),
  );
});

test('it fails on an unready status even when every part reads ready', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout: '{"status":"unready","parts":{"store":{"isReady":true}}}\n',
        exitCode: 1,
        stderr: 'command terminated with exit code 1\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'nixie is not ready after 30 tries: status "unready"\n',
  });
});

test('it passes naming the dependency parts once a degraded nixie reports ready', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"status":"degraded","parts":{"store":{"isReady":true}},"dependencies":{"imp_host":{"isReady":false,"reason":"impd 4.0.0 refuses imp client 3.2.1"},"disk":{"isReady":true}}}\n',
        exitCode: 1,
        stderr: 'command terminated with exit code 1\n',
      },
      {
        args: [],
        stdout:
          '{"status":"ready","parts":{"store":{"isReady":true}},"dependencies":{"imp_host":{"isReady":true},"disk":{"isReady":true}}}\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '== nixie ready: store, imp_host, disk\n',
    stderr: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory)
      .filter((call) => call.name !== 'sleep' && call.name !== 'timeout')
      .map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual(
    Array.from({ length: 2 }, () => [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      'k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health',
    ]),
  );

  expect(ctx.sleep.readCalls().map((call) => call.argv)).toStrictEqual([['10']]);
});

test('it fails after 30 tries naming each dependency part that is not ready', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"status":"degraded","parts":{"store":{"isReady":true}},"dependencies":{"imp_host":{"isReady":false,"reason":"impd 4.0.0 refuses imp client 3.2.1"},"disk":{"isReady":true}}}\n',
        exitCode: 1,
        stderr: 'command terminated with exit code 1\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'nixie is not ready after 30 tries: imp_host: impd 4.0.0 refuses imp client 3.2.1\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory)
      .filter((call) => call.name !== 'sleep' && call.name !== 'timeout')
      .map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual(
    Array.from({ length: 30 }, () => [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      'k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health',
    ]),
  );

  expect(ctx.sleep.readCalls().map((call) => call.argv)).toStrictEqual(
    Array.from({ length: 29 }, () => ['10']),
  );
});

test('it fails with the last error when no report comes back', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      { args: [], exitCode: 1, stderr: 'Error from server (NotFound): pods "nixie-0" not found\n' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'nixie is not ready after 30 tries: no report from nixie-0: Error from server (NotFound): pods "nixie-0" not found\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory)
      .filter((call) => call.name !== 'sleep' && call.name !== 'timeout')
      .map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual(
    Array.from({ length: 30 }, () => [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      'k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health',
    ]),
  );

  expect(ctx.sleep.readCalls().map((call) => call.argv)).toStrictEqual(
    Array.from({ length: 29 }, () => ['10']),
  );
});

test('it ends each try after 20 seconds and fails naming the hang', async () => {
  const ctx = setupTest();

  const timeout = createStubBin(ctx.stubDirectory, 'timeout', {
    answers: [{ args: [], exitCode: 124 }],
  });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true},"model":{"isReady":true}}}\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'nixie is not ready after 30 tries: no report from nixie-0: the try took longer than 20 s\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).filter(
      (call) => call.name !== 'sleep' && call.name !== 'timeout',
    ),
  ).toStrictEqual([]);

  expect(timeout.readCalls().map((call) => call.argv)).toStrictEqual(
    Array.from({ length: 30 }, () => [
      '-k',
      '5',
      '20',
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      'k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health',
    ]),
  );

  expect(ctx.sleep.readCalls().map((call) => call.argv)).toStrictEqual(
    Array.from({ length: 29 }, () => ['10']),
  );
});

test('it rejects a ready report from a try that then hangs', async () => {
  const ctx = setupTest();

  // runs the command, so its report prints, then ends the try as the TERM at 20 s does
  createStubBin(ctx.stubDirectory, 'timeout', {
    script: '#!/bin/sh\nshift 3\n"$@" || true\nexit 124\n',
  });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true},"model":{"isReady":true}}}\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'nixie is not ready after 30 tries: no report from nixie-0: the try took longer than 20 s\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory)
      .filter((call) => call.name !== 'sleep' && call.name !== 'timeout')
      .map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual(
    Array.from({ length: 30 }, () => [
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      'k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health',
    ]),
  );
});

test('it counts a try that the kill after the deadline ends as a hang', async () => {
  const ctx = setupTest();

  const timeout = createStubBin(ctx.stubDirectory, 'timeout', {
    answers: [{ args: [], exitCode: 137 }],
  });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      {
        args: [],
        stdout:
          '{"status":"ready","parts":{"store":{"isReady":true},"imp_host":{"isReady":true},"model":{"isReady":true}}}\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['root@geoffcloud'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'nixie is not ready after 30 tries: no report from nixie-0: the try took longer than 20 s\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).filter(
      (call) => call.name !== 'sleep' && call.name !== 'timeout',
    ),
  ).toStrictEqual([]);

  expect(timeout.readCalls().map((call) => call.argv)).toStrictEqual(
    Array.from({ length: 30 }, () => [
      '-k',
      '5',
      '20',
      'ssh',
      '-o',
      'BatchMode=yes',
      'root@geoffcloud',
      'k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie health',
    ]),
  );

  expect(ctx.sleep.readCalls().map((call) => call.argv)).toStrictEqual(
    Array.from({ length: 29 }, () => ['10']),
  );
});

test('it prints its usage without a host', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });
  createStubBin(ctx.stubDirectory, 'ssh', { answers: [] });

  const result = await runBashScript({ ...ctx, args: [], env: {} });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: check-nixie-ready.sh <host> [--v2]\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).filter(
      (call) => call.name !== 'sleep' && call.name !== 'timeout',
    ),
  ).toStrictEqual([]);
});

test('it requires a successful v2 report and allows a failed advisory part', async () => {
  const ctx = setupTest();

  const ready =
    '{"status":"ready","parts":[{"part":"store","isReady":true},{"part":"advice","isReady":false,"reason":"late"}]}';

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      { args: [], stdout: '{"status":"ready","parts":{}}' },
      { args: [], stdout: '{"status":"ready","parts":[]}' },
      { args: [], stdout: '{"status":"ready","parts":[{"part":"store"}]}' },
      { args: [], stdout: ready, exitCode: 1 },
      { args: [], stdout: ready },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['example.test', '--v2'], env: {} });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '== nixie v2 ready\n', stderr: '' });
  expect(ctx.sleep.readCalls()).toHaveLength(4);
});

test('it fails closed on degraded v2 health without logging report contents', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', {
    answers: [
      {
        args: [],
        stdout:
          '{"status":"degraded","parts":[{"part":"host","isReady":false,"reason":"fixture"}]}',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['example.test', '--v2'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'nixie is not ready after 30 tries: nixie v2 did not report ready\n',
  });
});

test('it retries unready and degraded status-only responses until v2 is ready', async () => {
  const ctx = setupTest();

  createStubBin(ctx.stubDirectory, 'timeout', { script: '#!/bin/sh\nshift 3\nexec "$@"\n' });

  createStubBin(ctx.stubDirectory, 'ssh', {
    answers: [
      { args: [], stdout: '{"status":"unready"}', exitCode: 1 },
      { args: [], stdout: '{"status":"degraded"}' },
      { args: [], stdout: '{"status":"ready"}' },
    ],
  });

  const result = await runBashScript({ ...ctx, args: ['example.test', '--v2'], env: {} });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '== nixie v2 ready\n', stderr: '' });
  expect(ctx.sleep.readCalls()).toHaveLength(2);
});
