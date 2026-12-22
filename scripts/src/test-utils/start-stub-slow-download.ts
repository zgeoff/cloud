import { startStubServer } from '@zgeoff/testing/server';
import type { StubServer } from '@zgeoff/testing/server';

export interface StubSlowDownloadOptions {
  // The bytes it serves at every path.
  readonly body: Uint8Array;

  // The speed of each connection.
  readonly bytesPerSecond: number;
}

// Stands in for a download server with slow connections: a GET gets the body, and a GET with
// `Range: bytes=<first>-` gets 206 and the rest, or 416 past the end, as Google's storage does.
// Any other request gets 500. It records each request, and stops after the test.
export function startStubSlowDownload(options: StubSlowDownloadOptions): StubServer {
  return startStubServer((request) => {
    const range = request.headers.get('range');
    const first = /^bytes=(?<first>\d+)-$/u.exec(range ?? '')?.groups?.['first'];

    if (request.method !== 'GET' || (range !== null && first === undefined)) {
      return new Response(
        `stub-slow-download: unexpected ${request.method} ${range ?? 'without a range'}`,
        { status: 500 },
      );
    }

    if (range === null) {
      return new Response(buildPacedStream(options.body, options.bytesPerSecond));
    }

    const size = options.body.length;

    if (Number(first) >= size) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    }

    const rest = options.body.subarray(Number(first));

    return new Response(buildPacedStream(rest, options.bytesPerSecond), {
      status: 206,
      headers: { 'content-range': `bytes ${first}-${size - 1}/${size}` },
    });
  });
}

const chunkBytes = 4096;

function buildPacedStream(body: Uint8Array, bytesPerSecond: number): ReadableStream<Uint8Array> {
  let sent = 0;
  let isCancelled = false;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (sent >= body.length) {
        controller.close();

        return;
      }

      controller.enqueue(body.slice(sent, sent + chunkBytes));

      sent += chunkBytes;

      await Bun.sleep((chunkBytes / bytesPerSecond) * 1000);

      // a client that hung up has cancelled the stream, which then takes no more calls
      if (!isCancelled && sent >= body.length) {
        controller.close();
      }
    },
    cancel() {
      isCancelled = true;
    },
  });
}
