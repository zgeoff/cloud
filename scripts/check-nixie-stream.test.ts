import { expect, mock, onTestFinished, test } from 'bun:test';
import { systemClock } from '@zgeoff/std';
import { HttpResponse, delay, http } from 'msw';
import { checkNixieStream } from './check-nixie-stream.ts';
import { network } from './src/test-utils/network.ts';
import { startStubNixieAPI } from './src/test-utils/start-stub-nixie-api.ts';
import { startStubNixieStream } from './src/test-utils/start-stub-nixie-stream.ts';

test('it holds the stream open, reads the same record count before and after, and revokes its session', async () => {
  const stub = startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1, 2, 3],
    keepaliveMs: 50,
    closeAfterMs: null,
  });

  const runRemote = mock<
    (command: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>
  >(() =>
    Promise.resolve({
      exitCode: 0,
      stdout: 'ABCD-2345\nworks until 2026-10-12T10:15:00Z\n',
      stderr: '',
    }),
  );

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  const exitCode = await checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 400,
    maxGapMs: 200,
    minEvents: 3,
    runRemote,
    printOut,
    printErr,
  });

  const [session] = stub.sessions;

  expect(exitCode).toBe(0);
  expect(printErr).not.toHaveBeenCalled();

  expect(runRemote.mock.calls).toStrictEqual([
    ['k3s kubectl -n nixie exec nixie-0 -c nixie -- nixie enrol-code'],
  ]);

  expect(stub.sessions).toStrictEqual([{ sessionID: expect.toBeString(), revoked: true }]);

  expect(stub.calls).toStrictEqual([
    'sessions/enrol',
    'conversation/read',
    'live/follow',
    'conversation/read',
    'nixie/read',
    'sessions/revoke',
  ]);

  expect(printOut.mock.calls).toStrictEqual([
    [`enrolled check session ${session?.sessionID}\n`],
    ['conversation records before: 3\n'],
    [
      expect.toSatisfy((line: string) =>
        /^stream held for 0\.\d s: opened, \d+ events, \d+ keepalives, longest wait 0\.\d s, 0 records, 0 changes\n$/u.test(
          line,
        ),
      ),
    ],
    ['conversation records after: 3\n'],
    ['nixie is running\n'],
    [`revoked check session ${session?.sessionID}\n`],
    ['stream check passed\n'],
  ]);
});

test('it fails when nixie is paused, names the cause and since, and still revokes its session', async () => {
  const stub = startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1, 2, 3],
    keepaliveMs: 50,
    closeAfterMs: null,
    paused: { cause: 'spending', since: '2026-11-26T08:00:00.000Z' },
  });

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  const exitCode = await checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 400,
    maxGapMs: 200,
    minEvents: 3,
    runRemote: () => Promise.resolve({ exitCode: 0, stdout: 'ABCD-2345\n', stderr: '' }),
    printOut,
    printErr,
  });

  expect(exitCode).toBe(1);
  expect(stub.sessions).toStrictEqual([{ sessionID: expect.toBeString(), revoked: true }]);

  expect(printErr.mock.calls).toStrictEqual([
    ['check-nixie-stream: nixie is paused, cause spending, since 2026-11-26T08:00:00.000Z\n'],
  ]);

  expect(printOut.mock.calls.flat()).not.toContain('nixie is running\n');
  expect(printOut.mock.calls.flat()).not.toContain('stream check passed\n');
});

test('it passes when a record arrives during the hold, and revokes its session', async () => {
  const stub = startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1, 2, 3],
    keepaliveMs: 50,
    closeAfterMs: null,
  });

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  const running = checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 400,
    maxGapMs: 200,
    minEvents: 3,
    runRemote: () => Promise.resolve({ exitCode: 0, stdout: 'ABCD-2345\n', stderr: '' }),
    printOut,
    printErr,
  });

  await stub.waitForStream();

  stub.appendRecord();

  const exitCode = await running;

  expect(exitCode).toBe(0);
  expect(stub.sessions).toStrictEqual([{ sessionID: expect.toBeString(), revoked: true }]);
  expect(printErr).not.toHaveBeenCalled();

  // the stream's times and its other counts depend on timing, so they are masked
  const lines = printOut.mock.calls
    .flat()
    .map((line) =>
      line.replace(/^stream .*(?<records>, \d+ records), \d+ changes\n$/u, 'stream$<records>\n'),
    );

  expect(lines).toStrictEqual([
    expect.toStartWith('enrolled check session '),
    'conversation records before: 3\n',
    'stream, 1 records\n',
    'conversation records after: 4\n',
    'nixie is running\n',
    expect.toStartWith('revoked check session '),
    'stream check passed\n',
  ]);
});

test('it passes when records replace the keepalives for the whole hold', async () => {
  const stub = startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1, 2, 3],
    keepaliveMs: 200,
    closeAfterMs: null,
  });

  const printErr = mock<(text: string) => void>();

  const running = checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 600,
    maxGapMs: 150,
    minEvents: 5,
    runRemote: () => Promise.resolve({ exitCode: 0, stdout: 'ABCD-2345\n', stderr: '' }),
    printOut: mock<(text: string) => void>(),
    printErr,
  });

  await stub.waitForStream();

  // a record every 50 ms keeps the stream busy, so it idles for no keepalive
  const chat = setInterval(() => {
    stub.appendRecord();
  }, 50);

  onTestFinished(() => {
    clearInterval(chat);
  });

  const exitCode = await running;

  expect(exitCode).toBe(0);
  expect(printErr).not.toHaveBeenCalled();
});

test('it fails when nixie closes the stream before the hold ends', async () => {
  startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1],
    keepaliveMs: 50,
    closeAfterMs: 100,
  });

  const printErr = mock<(text: string) => void>();

  const exitCode = await checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 400,
    maxGapMs: 200,
    minEvents: 1,
    runRemote: () => Promise.resolve({ exitCode: 0, stdout: 'ABCD-2345\n', stderr: '' }),
    printOut: mock<(text: string) => void>(),
    printErr,
  });

  expect(exitCode).toBe(1);

  expect(printErr.mock.calls).toStrictEqual([
    ['check-nixie-stream: the stream did not stay open: closed\n'],
  ]);
});

test('it fails when the stream sends no headers, and still revokes its session', async () => {
  const stub = startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1],
    keepaliveMs: 50,
    closeAfterMs: null,
  });

  network.use(
    http.post('https://nixie.test/rpc/live/follow', async (info) => {
      const aborted = Promise.withResolvers<void>();

      info.request.signal.addEventListener('abort', () => {
        aborted.resolve();
      });

      await aborted.promise;

      return new HttpResponse(null, { status: 499 });
    }),
  );

  const printErr = mock<(text: string) => void>();

  const exitCode = await checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 300,
    maxGapMs: 200,
    minEvents: 3,
    runRemote: () => Promise.resolve({ exitCode: 0, stdout: 'ABCD-2345\n', stderr: '' }),
    printOut: mock<(text: string) => void>(),
    printErr,
  });

  expect(exitCode).toBe(1);
  expect(stub.sessions).toStrictEqual([{ sessionID: expect.toBeString(), revoked: true }]);

  expect(printErr.mock.calls).toStrictEqual([
    [
      'check-nixie-stream: cannot open the stream: live/follow never opened: no response within 300 ms\n',
    ],
  ]);
}, 3000);

test('it fails when late headers leave the open stream shorter than the hold', async () => {
  const stub = startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1],
    keepaliveMs: 50,
    closeAfterMs: null,
  });

  network.use(
    http.post('https://nixie.test/rpc/live/follow', async (info) => {
      await delay(200);

      const stream = startStubNixieStream({
        clock: systemClock,
        keepaliveMs: 50,
        closeAfterMs: 300,
        signal: info.request.signal,
      });

      onTestFinished(() => {
        stream.stop();
      });

      stream.sendOpened();

      return new HttpResponse(stream.body, { headers: { 'content-type': 'text/event-stream' } });
    }),
  );

  const printErr = mock<(text: string) => void>();

  const exitCode = await checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 400,
    maxGapMs: 300,
    minEvents: 3,
    runRemote: () => Promise.resolve({ exitCode: 0, stdout: 'ABCD-2345\n', stderr: '' }),
    printOut: mock<(text: string) => void>(),
    printErr,
  });

  expect(exitCode).toBe(1);
  expect(stub.sessions).toStrictEqual([{ sessionID: expect.toBeString(), revoked: true }]);

  expect(printErr.mock.calls).toStrictEqual([
    ['check-nixie-stream: the stream did not stay open: closed\n'],
  ]);
});

test('it fails when the stream never sends its opened event, and still revokes its session', async () => {
  const stub = startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1],
    keepaliveMs: 50,
    closeAfterMs: null,
  });

  network.use(
    http.post('https://nixie.test/rpc/live/follow', (info) => {
      const stream = startStubNixieStream({
        clock: systemClock,
        keepaliveMs: 50,
        closeAfterMs: null,
        signal: info.request.signal,
      });

      onTestFinished(() => {
        stream.stop();
      });

      return new HttpResponse(stream.body, { headers: { 'content-type': 'text/event-stream' } });
    }),
  );

  const printErr = mock<(text: string) => void>();

  const exitCode = await checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 400,
    maxGapMs: 200,
    minEvents: 3,
    runRemote: () => Promise.resolve({ exitCode: 0, stdout: 'ABCD-2345\n', stderr: '' }),
    printOut: mock<(text: string) => void>(),
    printErr,
  });

  expect(exitCode).toBe(1);
  expect(stub.sessions).toStrictEqual([{ sessionID: expect.toBeString(), revoked: true }]);

  expect(printErr.mock.calls).toStrictEqual([
    ['check-nixie-stream: the stream never sent its opened event\n'],
  ]);
});

test('it fails when the stream hears nothing for longer than the allowed wait', async () => {
  startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1],
    keepaliveMs: null,
    closeAfterMs: null,
  });

  const printErr = mock<(text: string) => void>();

  const exitCode = await checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 400,
    maxGapMs: 200,
    minEvents: 3,
    runRemote: () => Promise.resolve({ exitCode: 0, stdout: 'ABCD-2345\n', stderr: '' }),
    printOut: mock<(text: string) => void>(),
    printErr,
  });

  expect(exitCode).toBe(1);

  expect(printErr.mock.calls).toStrictEqual([
    ['check-nixie-stream: the stream went more than 0.2 s with no event\n'],
    ['check-nixie-stream: the stream carried 2 events, fewer than 3\n'],
  ]);
});

test('it calls nixie nowhere when the pod gives no enrolment code', async () => {
  const stub = startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1],
    keepaliveMs: 50,
    closeAfterMs: null,
  });

  const printErr = mock<(text: string) => void>();

  const exitCode = await checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 400,
    maxGapMs: 200,
    minEvents: 3,
    runRemote: () =>
      Promise.resolve({ exitCode: 1, stdout: '', stderr: 'error: pod nixie-0 not found\n' }),
    printOut: mock<(text: string) => void>(),
    printErr,
  });

  expect(exitCode).toBe(1);
  expect(stub.calls).toStrictEqual([]);

  expect(printErr.mock.calls).toStrictEqual([
    ['check-nixie-stream: cannot get an enrolment code (exit 1): error: pod nixie-0 not found\n'],
  ]);
});

test('it stops with no session when nixie refuses the enrolment code', async () => {
  const stub = startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1],
    keepaliveMs: 50,
    closeAfterMs: null,
  });

  const printErr = mock<(text: string) => void>();

  const exitCode = await checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 400,
    maxGapMs: 200,
    minEvents: 3,
    runRemote: () => Promise.resolve({ exitCode: 0, stdout: 'WXYZ-6789\n', stderr: '' }),
    printOut: mock<(text: string) => void>(),
    printErr,
  });

  expect(exitCode).toBe(1);
  expect(stub.calls).toStrictEqual(['sessions/enrol']);
  expect(stub.sessions).toStrictEqual([]);

  expect(printErr.mock.calls).toStrictEqual([
    [
      'check-nixie-stream: cannot enrol a check session: sessions/enrol answered 400 ENROLMENT_CODE_INVALID\n',
    ],
  ]);
});

test('it revokes its session when a read breaks off after the headers', async () => {
  const stub = startStubNixieAPI({
    url: 'https://nixie.test',
    enrolCodes: ['ABCD-2345'],
    sequences: [1],
    keepaliveMs: 50,
    closeAfterMs: null,
  });

  network.use(
    http.post('https://nixie.test/rpc/conversation/read', () => {
      const body = new ReadableStream({
        // a start that rejects errors the body, as a connection closed mid-body does
        start: () => Promise.reject(new Error('the ingress closed the connection')),
      });

      return new HttpResponse(body, { headers: { 'content-type': 'application/json' } });
    }),
  );

  const printErr = mock<(text: string) => void>();

  const exitCode = await checkNixieStream({
    url: 'https://nixie.test',
    holdMs: 400,
    maxGapMs: 200,
    minEvents: 3,
    runRemote: () => Promise.resolve({ exitCode: 0, stdout: 'ABCD-2345\n', stderr: '' }),
    printOut: mock<(text: string) => void>(),
    printErr,
  });

  expect(exitCode).toBe(1);
  expect(stub.sessions).toStrictEqual([{ sessionID: expect.toBeString(), revoked: true }]);

  expect(printErr.mock.calls).toStrictEqual([
    [
      "check-nixie-stream: cannot count the conversation's records before: conversation/read answered 200 with a body that broke off\n",
    ],
  ]);
});
