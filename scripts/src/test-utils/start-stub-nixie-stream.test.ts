import { expect, onTestFinished, test } from 'bun:test';
import { createFakeClock } from '@zgeoff/testing/clock';
import { startStubNixieStream } from './start-stub-nixie-stream.ts';

function setupTest() {
  return { clock: createFakeClock() };
}

test('it opens with an empty comment and writes each live event as a message event, a record with its sequence as the id, as oRPC 2.0.0-beta.52 does', async () => {
  const ctx = setupTest();

  const stream = startStubNixieStream({
    clock: ctx.clock,
    keepaliveMs: null,
    closeAfterMs: null,
    signal: new AbortController().signal,
  });

  onTestFinished(() => {
    stream.stop();
  });

  stream.sendOpened();
  stream.sendRecord(4);
  stream.sendChanged(['tasks']);
  stream.stop();

  const text = await new Response(stream.body).text();

  expect(text).toBe(
    [
      ': \n\n',
      'event: message\ndata: {"json":{"kind":"opened"}}\n\n',
      'event: message\nid: 4\ndata: {"json":{"kind":"record","record":{"kind":"message","message":{"text":"record 4"},"recordedAt":"2026-10-12T00:00:04.000Z","sequence":4,"thread":"conversation"}},"meta":[["date","record","recordedAt"]]}\n\n',
      'event: message\ndata: {"json":{"kind":"changed","topics":["tasks"]}}\n\n',
    ].join(''),
  );
});

test.each([
  [1, 19],
  [2, 20],
  [2, 39],
  [3, 40],
])('it sends %i empty comments by %i ms with a 20 ms keepalive', async (comments, elapsedMs) => {
  const ctx = setupTest();

  const stream = startStubNixieStream({
    clock: ctx.clock,
    keepaliveMs: 20,
    closeAfterMs: null,
    signal: new AbortController().signal,
  });

  onTestFinished(() => {
    stream.stop();
  });

  ctx.clock.advance(elapsedMs);
  stream.stop();

  const text = await new Response(stream.body).text();

  expect(text).toBe(': \n\n'.repeat(comments));
});

test.each([
  [19, ''],
  [20, ': \n\n'],
])(
  'it restarts the keepalive wait at each event, so %i ms after an event it has sent %j',
  async (afterEventMs, keepalive) => {
    const ctx = setupTest();

    const stream = startStubNixieStream({
      clock: ctx.clock,
      keepaliveMs: 20,
      closeAfterMs: null,
      signal: new AbortController().signal,
    });

    onTestFinished(() => {
      stream.stop();
    });

    ctx.clock.advance(10);
    stream.sendOpened();
    ctx.clock.advance(afterEventMs);
    stream.stop();

    const text = await new Response(stream.body).text();

    expect(text).toBe(`: \n\nevent: message\ndata: {"json":{"kind":"opened"}}\n\n${keepalive}`);
  },
);

test.each([
  [2, 109],
  [0, 110],
])(
  'it leaves %i timers pending at %i ms with its close deadline at 110 ms',
  (pending, elapsedMs) => {
    const ctx = setupTest();

    const stream = startStubNixieStream({
      clock: ctx.clock,
      keepaliveMs: 20,
      closeAfterMs: 110,
      signal: new AbortController().signal,
    });

    onTestFinished(() => {
      stream.stop();
    });

    ctx.clock.advance(elapsedMs);

    expect(ctx.clock.countPending()).toBe(pending);
  },
);

test('it sends the keepalives due before its close time, and then ends the body', async () => {
  const ctx = setupTest();

  const stream = startStubNixieStream({
    clock: ctx.clock,
    keepaliveMs: 20,
    closeAfterMs: 110,
    signal: new AbortController().signal,
  });

  onTestFinished(() => {
    stream.stop();
  });

  ctx.clock.advance(110);

  const text = await new Response(stream.body).text();

  expect(text).toBe(': \n\n'.repeat(6));
});

test('it keeps the body open at 109 ms with its close deadline at 110 ms', async () => {
  const ctx = setupTest();

  const stream = startStubNixieStream({
    clock: ctx.clock,
    keepaliveMs: 20,
    closeAfterMs: 110,
    signal: new AbortController().signal,
  });

  onTestFinished(() => {
    stream.stop();
  });

  const reading = new Response(stream.body).text();

  ctx.clock.advance(109);

  // a macrotask turn runs every microtask first, so a close by 109 ms has reached the read by then
  const outcome = await Promise.race([
    reading,
    new Promise((resolve) => {
      setImmediate(() => {
        resolve('still open');
      });
    }),
  ]);

  expect(outcome).toBe('still open');
});

test('it ends the stream when the client aborts', async () => {
  const ctx = setupTest();

  const leaving = new AbortController();

  const stream = startStubNixieStream({
    clock: ctx.clock,
    keepaliveMs: 20,
    closeAfterMs: null,
    signal: leaving.signal,
  });

  onTestFinished(() => {
    stream.stop();
  });

  leaving.abort();

  const text = await new Response(stream.body).text();

  expect(text).toBe(': \n\n');
});

test('it leaves no timer pending once the client aborts', () => {
  const ctx = setupTest();

  const leaving = new AbortController();

  const stream = startStubNixieStream({
    clock: ctx.clock,
    keepaliveMs: 20,
    closeAfterMs: 110,
    signal: leaving.signal,
  });

  onTestFinished(() => {
    stream.stop();
  });

  leaving.abort();

  expect(ctx.clock.countPending()).toBe(0);
});
