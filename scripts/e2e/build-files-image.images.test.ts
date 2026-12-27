// The image run as the cluster runs it; not k3s, the tunnel or Cloudflare's own limits. Run it
// through scripts/run-image-tests.ts.
import { expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { z } from 'zod';
import { readVersionPin } from '../read-version-pin.ts';
import { createRunID } from '../src/test-utils/create-run-id.ts';
import { pullPinnedImage } from '../src/test-utils/pull-pinned-image.ts';
import { readRequiredEnv } from '../src/test-utils/read-required-env.ts';
import { registerDockerCleanup } from '../src/test-utils/register-docker-cleanup.ts';
import { runChecked } from '../src/test-utils/run-checked.ts';

// What every case needs: a volume owned by the image's nonroot uid, as the pod's fsGroup leaves it,
// and the service on it with the hashes of two fixed test tokens, as the cluster runs it. It
// returns once /healthz answers.
async function setupTest() {
  const script = 'scripts/run-image-tests.ts';
  const image = readRequiredEnv('FILES_IMAGE', script);
  const name = `files-image-${readRequiredEnv('FILES_RUN', script)}-${createRunID()}`;
  const tree = createTempDir('files-image-').path;

  // the pinned restic image, which has a shell, chowns each volume and lists it
  const resticImage = await readVersionPin(
    join(import.meta.dir, '../../images/atc-gateway/versions.env'),
    'RESTIC_IMAGE',
  );

  await pullPinnedImage(resticImage);

  registerDockerCleanup({ containers: [name, `${name}-setup`], volumes: [`${name}-data`] });

  const agentHash = new Bun.CryptoHasher('sha256').update('agent-token-image-test').digest('hex');
  const ownerHash = new Bun.CryptoHasher('sha256').update('owner-token-image-test').digest('hex');

  // waits for /healthz on the published port, and returns the service's URL
  const waitUntilServing = async () => {
    const published = await runChecked(['docker', 'port', name, '8080/tcp']);

    const url = `http://127.0.0.1:${published.stdout.trim().split(':').at(-1)}`;

    await waitFor(
      async () => {
        const health = await run(['curl', '-q', '--noproxy', '*', '-sf', `${url}/healthz`]);

        if (health.exitCode !== 0) {
          const logs = await run(['docker', 'logs', '--tail', '20', name]);

          throw new Error(`curl exited ${health.exitCode}:\n${logs.stdout}${logs.stderr}`);
        }
      },
      { label: `${name} to answer /healthz`, timeoutMs: 30_000 },
    );

    return url;
  };

  await runChecked(['docker', 'volume', 'create', `${name}-data`]);

  await runChecked([
    'docker',
    'run',
    '--rm',
    '--name',
    `${name}-setup`,
    '--user',
    '0',
    '--entrypoint',
    '/bin/sh',
    '-v',
    `${name}-data:/s`,
    resticImage,
    '-c',
    'chown 65532:65532 /s',
  ]);

  await runChecked([
    'docker',
    'run',
    '-d',
    '--name',
    name,
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '-v',
    `${name}-data:/data`,
    '-p',
    '127.0.0.1::8080',
    '-e',
    'FILES_PUBLIC_URL=https://files.fixture.invalid',
    '-e',
    `FILES_AGENT_TOKEN_SHA256=${agentHash}`,
    '-e',
    `FILES_OWNER_TOKEN_SHA256=${ownerHash}`,
    image,
  ]);

  return {
    tree,
    name,
    resticImage,
    url: await waitUntilServing(),
    waitUntilServing,

    // curl with no proxy and no user config
    runCurl: (...args: readonly string[]) =>
      runChecked(['curl', '-q', '--noproxy', '*', '-sS', ...args]),
    agentHeader: 'Authorization: Bearer agent-token-image-test',
    ownerHeader: 'Authorization: Bearer owner-token-image-test',

    parseUpload: (text: string) =>
      z
        .object({ id: z.string(), contentType: z.string(), uploader: z.string() })
        .parse(JSON.parse(text)),
  };
}

test('it serves an uploaded PNG inline with nosniff and the sandbox policy', async () => {
  const ctx = await setupTest();

  const shot = join(ctx.tree, 'shot.png');
  const served = join(ctx.tree, 'served');
  const headers = join(ctx.tree, 'headers');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

  await writeFile(shot, png);

  const response = await ctx.runCurl(
    '-H',
    ctx.agentHeader,
    '-F',
    `file=@${shot}`,
    `${ctx.url}/api/files`,
  );

  const upload = ctx.parseUpload(response.stdout);

  await ctx.runCurl('-D', headers, '-o', served, `${ctx.url}/${upload.id}/shot.png`);

  // the recorded type, then the uploader
  expect([upload.contentType, upload.uploader]).toStrictEqual(['image/png', 'agent']);

  const body = await readFile(served);
  const received = await readFile(headers, 'utf8');

  expect(body).toStrictEqual(png);

  expect(
    received
      .replaceAll('\r', '')
      .split('\n')
      .slice(0, -1)
      .filter((line) => !/^date:/iu.test(line))
      .toSorted((left, right) => (left.toUpperCase() < right.toUpperCase() ? -1 : 1)),
  ).toStrictEqual([
    '',
    'Cache-Control: no-store',
    'Content-Disposition: inline; filename="shot.png"; filename*=UTF-8\'\'shot.png',
    'content-length: 12',
    "Content-Security-Policy: default-src 'none'; sandbox",
    'Content-Type: image/png',
    'HTTP/1.1 200 OK',
    'X-Content-Type-Options: nosniff',
  ]);
});

test('it serves an uploaded HTML file as an octet stream attachment', async () => {
  const ctx = await setupTest();

  const page = join(ctx.tree, 'page.html');
  const headers = join(ctx.tree, 'headers');

  await writeFile(page, '<!doctype html><script>alert(1)</script>');

  const response = await ctx.runCurl(
    '-H',
    ctx.ownerHeader,
    '-F',
    `file=@${page};type=image/png`,
    `${ctx.url}/api/files`,
  );

  const upload = ctx.parseUpload(response.stdout);

  await ctx.runCurl('-D', headers, '-o', '/dev/null', `${ctx.url}/${upload.id}/page.html`);

  // the recorded type
  expect(upload.contentType).toBe('text/html');

  const received = await readFile(headers, 'utf8');

  expect(
    received
      .replaceAll('\r', '')
      .split('\n')
      .filter((line) => /^(?:content-type|content-disposition):/iu.test(line))
      .toSorted(),
  ).toStrictEqual([
    'Content-Disposition: attachment; filename="page.html"; filename*=UTF-8\'\'page.html',
    'Content-Type: application/octet-stream',
  ]);
});

test('it refuses an upload without a token with 401', async () => {
  const ctx = await setupTest();

  const note = join(ctx.tree, 'note.txt');

  await writeFile(note, 'no token\n');

  const response = await ctx.runCurl(
    '-o',
    '/dev/null',
    '-w',
    '%{http_code}',
    '-F',
    `file=@${note}`,
    `${ctx.url}/api/files`,
  );

  const stored = await runChecked([
    'docker',
    'run',
    '--rm',
    '--entrypoint',
    '/bin/ls',
    '-v',
    `${ctx.name}-data:/data`,
    ctx.resticImage,
    '/data/files',
  ]);

  // the HTTP status, then the stored files
  expect(response.stdout).toBe('401');
  expect(stored.stdout).toBe('');
});

test('it keeps an upload on its volume across a restart', async () => {
  const ctx = await setupTest();

  const note = join(ctx.tree, 'note.txt');
  const served = join(ctx.tree, 'served');

  await writeFile(note, 'kept across a restart\n');

  const response = await ctx.runCurl(
    '-H',
    ctx.ownerHeader,
    '-F',
    `file=@${note}`,
    `${ctx.url}/api/files`,
  );

  const upload = ctx.parseUpload(response.stdout);

  await runChecked(['docker', 'restart', ctx.name]);

  const url = await ctx.waitUntilServing();

  await ctx.runCurl('-o', served, `${url}/${upload.id}/note.txt`);

  const body = await readFile(served, 'utf8');

  expect(body).toBe('kept across a restart\n');
});
