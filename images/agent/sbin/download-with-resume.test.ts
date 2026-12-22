import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from '../../../scripts/src/test-utils/run-bash-script.ts';
import { startStubSlowDownload } from '../../../scripts/src/test-utils/start-stub-slow-download.ts';

async function setupTest() {
  const temp = createTempDir('download-with-resume-');
  const stubDirectory = join(temp.path, 'bin');
  const script = join(temp.path, 'run.sh');

  // the step's own shebang is sh, which CI's runner links to dash, as the image does
  await writeFile(script, 'exec sh "$@"\n');

  return {
    tempDirectory: temp.path,
    stubDirectory,
    script,
    step: join(import.meta.dir, 'download-with-resume.sh'),
    file: join(temp.path, 'chrome.zip'),

    // the pause between attempts, recorded and returning at once
    sleep: createStubBin(stubDirectory, 'sleep'),
  };
}

test('it finishes a download whose every connection stays under the speed floor', async () => {
  const ctx = await setupTest();

  const body = Uint8Array.from({ length: 393_216 }, (_, index) => index % 256);

  // 384 KiB at 128 KiB/s takes 3 s, and the floor ends each attempt after about 1 s
  const server = startStubSlowDownload({ body, bytesPerSecond: 131_072 });

  const result = await runBashScript({
    ...ctx,
    args: [
      ctx.step,
      ctx.file,
      `${server.url}/chrome.zip`,
      '-q',
      '--noproxy',
      '*',
      '--speed-limit',
      '1048576',
      '--speed-time',
      '1',
    ],
    commands: ['sh', 'curl', 'stat'],
    env: {},
  });

  // how many bytes each attempt fetched depends on timing, so the counts are masked
  const lines = result.stderr.replaceAll(/with \d+ bytes/gu, 'with <n> bytes').split('\n');

  const starts = server.requests.map((request) =>
    Number(/\d+/u.exec(request.headers['range'] ?? '')?.[0] ?? 0),
  );

  expect({ ...result, stderr: [...new Set(lines)].toSorted() }).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: [
      '',
      'curl: (28) Operation too slow. Less than 1048576 bytes/sec transferred the last 1 seconds',
      'download-with-resume: curl exited 28 with <n> bytes, resuming in 2s',
    ],
  });

  const downloaded = await Bun.file(ctx.file).bytes();

  expect(downloaded).toStrictEqual(body);

  // the first request asks for the whole file, and each later one for the bytes after the last
  expect(server.requests[0]?.headers['range']).toBeUndefined();
  expect(starts.length).toBeGreaterThan(1);
  expect(starts).toStrictEqual([...new Set(starts)].toSorted((left, right) => left - right));

  expect(ctx.sleep.readCalls().map((call) => call.argv)).toStrictEqual(
    starts.slice(1).map(() => ['2']),
  );
});

test("it fails with curl's status after 5 attempts in a row that add no bytes", async () => {
  const ctx = await setupTest();

  // nothing listens on port 1, so each attempt fails at once and adds no bytes
  const result = await runBashScript({
    ...ctx,
    args: [ctx.step, ctx.file, 'http://127.0.0.1:1/chrome.zip', '-q', '--noproxy', '*'],
    commands: ['sh', 'curl', 'stat'],
    env: {},
  });

  // curl writes its own message, whose wording changes between curl releases, so it is masked
  const stderr = result.stderr.replaceAll(/^(?<code>curl: \(7\)) .*/gmu, '$<code> <message>');

  const resuming =
    'curl: (7) <message>\ndownload-with-resume: curl exited 7 with 0 bytes, resuming in 2s\n';

  expect({ ...result, stderr }).toStrictEqual({
    exitCode: 7,
    stdout: '',
    stderr: `${resuming.repeat(4)}curl: (7) <message>\ndownload-with-resume: curl exited 7 with 0 bytes, after 5 attempts that added none\n`,
  });

  expect(ctx.sleep.readCalls().map((call) => call.argv)).toStrictEqual([
    ['2'],
    ['2'],
    ['2'],
    ['2'],
  ]);
});

test('it refuses a call without a url', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    args: [ctx.step, ctx.file],
    commands: ['sh'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'usage: download-with-resume <file> <url> [<curl option>...]\n',
  });
});
