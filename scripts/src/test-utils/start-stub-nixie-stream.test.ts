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
  [19, 1],
  [20, 2],
  [39, 2],
  [40, 3],
])(
  'it has sent %i ms after the open, with a keepalive every 20 ms, %i empty comments',
  async (elapsedMs, comments) => {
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
  },
);

test('it restarts the keepalive wait at each event', async () => {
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
  ctx.clock.advance(19);
  stream.stop();

  const text = await new Response(stream.body).text();

  expect(text).toBe(': \n\nevent: message\ndata: {"json":{"kind":"opened"}}\n\n');
});

test('it closes the stream at its close time and sends no keepalive after it', async () => {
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

  ctx.clock.advance(200);

  const text = await new Response(stream.body).text();

  expect(text).toBe(': \n\n'.repeat(6));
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
