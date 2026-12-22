import { expect, test } from 'bun:test';
import { startStubSlowDownload } from './start-stub-slow-download.ts';

test('it serves the whole body with 200 at the speed it was given', async () => {
  const body = new Uint8Array(65_536).fill(7);

  const server = startStubSlowDownload({ body, bytesPerSecond: 65_536 });
  const startedMs = performance.now();

  const response = await fetch(`${server.url}/chrome.zip`);
  const received = await response.bytes();

  expect({ status: response.status, received }).toStrictEqual({ status: 200, received: body });

  // 64 KiB at 64 KiB/s: a pause of 1/16 s follows each of its 16 writes of 4 KiB
  expect(performance.now() - startedMs).toBeGreaterThanOrEqual(900);
});

test('it answers a range with 206 and the bytes from its first byte on', async () => {
  const body = Uint8Array.from({ length: 8192 }, (_, index) => index % 256);
  const server = startStubSlowDownload({ body, bytesPerSecond: 1_048_576 });

  const response = await fetch(`${server.url}/chrome.zip`, {
    headers: { range: 'bytes=5000-' },
  });

  const received = await response.bytes();

  expect({
    status: response.status,
    contentRange: response.headers.get('content-range'),
    received,
  }).toStrictEqual({
    status: 206,
    contentRange: 'bytes 5000-8191/8192',
    received: body.slice(5000),
  });
});

test('it answers a range past the end with 416', async () => {
  const server = startStubSlowDownload({ body: new Uint8Array(8), bytesPerSecond: 1_048_576 });

  const response = await fetch(`${server.url}/chrome.zip`, { headers: { range: 'bytes=8-' } });

  expect({
    status: response.status,
    contentRange: response.headers.get('content-range'),
  }).toStrictEqual({ status: 416, contentRange: 'bytes */8' });
});

test.each([
  { method: 'POST', headers: {}, refusal: 'POST without a range' },
  { method: 'GET', headers: { range: 'bytes=-5' }, refusal: 'GET bytes=-5' },
])('it refuses $refusal with 500', async (row) => {
  const server = startStubSlowDownload({ body: new Uint8Array(8), bytesPerSecond: 1_048_576 });

  const response = await fetch(`${server.url}/chrome.zip`, {
    method: row.method,
    headers: row.headers,
  });

  const text = await response.text();

  expect({ status: response.status, text }).toStrictEqual({
    status: 500,
    text: `stub-slow-download: unexpected ${row.refusal}`,
  });
});
