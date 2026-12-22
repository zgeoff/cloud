import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { startStubServer } from '@zgeoff/testing/server';
import invariant from 'tiny-invariant';
import { runBashScript } from './scripts/src/test-utils/run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('curl-retry-');
  const script = join(temp.path, 'download.sh');

  // as a RUN step does: sh splits $CURL_RETRY into words
  await writeFile(
    script,
    `exec sh -c 'curl -q --noproxy "*" -fsSL $CURL_RETRY -o "$0" "$1"' "$@"\n`,
  );

  return { tempDirectory: temp.path, stubDirectory: join(temp.path, 'bin'), script };
}

test('it retries a transfer that stalls after its headers and then fails with exit 28', async () => {
  const ctx = await setupTest();

  // headers and the first bytes of a body that never ends. Bytes under the speed floor, because
  // curl averages over several seconds, and a larger burst holds it above the floor that long
  const server = startStubServer(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(512));
          },
        }),
      ),
  );

  const dockerfile = await Bun.file(join(import.meta.dir, 'images/agent/Dockerfile')).text();

  const declared = /^ARG CURL_RETRY="(?<options>.*)"$/mu.exec(dockerfile)?.groups?.['options'];

  invariant(declared !== undefined, 'the Dockerfile declares CURL_RETRY');

  // only the values of options it already sets: curl gives --speed-limit a default whenever
  // --speed-time is set, so an added option would end a stall without the Dockerfile's options
  const options = declared
    .replace(/--speed-time \d+/u, '--speed-time 1')
    .replace(/--retry-delay \d+/u, '--retry-delay 1')
    .replace(/--retry \d+/u, '--retry 1');

  const result = await runBashScript({
    ...ctx,
    args: [join(ctx.tempDirectory, 'go.tar.gz'), `${server.url}/go.tar.gz`],
    commands: ['sh', 'curl'],
    env: { CURL_RETRY: options },
  });

  expect(result).toStrictEqual({
    exitCode: 28,
    stdout: '',
    stderr:
      'curl: (28) Operation too slow. Less than 1024 bytes/sec transferred the last 1 seconds\n'.repeat(
        2,
      ),
  });

  expect(server.requests.map((request) => `${request.method} ${request.path}`)).toStrictEqual([
    'GET /go.tar.gz',
    'GET /go.tar.gz',
  ]);
});
