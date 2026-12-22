import { expect, onTestFinished, test } from 'bun:test';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { startStubAptArchive } from './start-stub-apt-archive.ts';

async function setupTest() {
  const temp = createTempDir('start-stub-apt-archive-');
  const directory = join(temp.path, 'archive');

  await mkdir(join(directory, 'root'), { recursive: true });

  const start = async () => {
    const server = await startStubAptArchive(directory, 0);

    onTestFinished(() => {
      server.close();
      server.closeAllConnections();
    });

    const address = server.address();

    return `http://127.0.0.1:${typeof address === 'object' ? address?.port : address}`;
  };

  // curl with no proxy and a home in the test's folder; prints the body then the status
  const curl = [
    'env',
    '-i',
    'PATH=/usr/bin:/bin',
    `HOME=${temp.path}`,
    'curl',
    '-q',
    '--noproxy',
    '*',
    '-sS',
    '--max-time',
    '5',
    '-w',
    ' %{http_code}',
  ];

  return { directory, start, curl };
}

test('it serves a file under its root and records the get with the host name', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.directory, 'root/ubuntu/dists/noble'), { recursive: true });
  await writeFile(join(ctx.directory, 'root/ubuntu/dists/noble/Release'), 'Suite: noble\n');

  const url = await ctx.start();

  const result = await run([
    ...ctx.curl,
    '-H',
    'Host: archive.ubuntu.com',
    `${url}/ubuntu/dists/noble/Release`,
  ]);

  expect(result.stdout).toBe('Suite: noble\n 200');

  await expect(readFile(join(ctx.directory, 'requests'), 'utf8')).resolves.toBe(
    '200 archive.ubuntu.com /ubuntu/dists/noble/Release\n',
  );

  const entries = await readdir(ctx.directory);

  expect(entries.toSorted()).toStrictEqual(['requests', 'root']);
});

test('it answers 404 for a path it does not hold', async () => {
  const ctx = await setupTest();
  const url = await ctx.start();
  const result = await run([...ctx.curl, `${url}/ubuntu/dists/noble/InRelease`]);

  expect(result.stdout).toBe(' 404');

  await expect(readFile(join(ctx.directory, 'requests'), 'utf8')).resolves.toBe(
    '404 127.0.0.1 /ubuntu/dists/noble/InRelease\n',
  );
});

test('it answers 404 for a path that climbs out of its root', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.directory, 'outside'), 'outside\n');

  const url = await ctx.start();
  const result = await run([...ctx.curl, '--path-as-is', `${url}/../outside`]);

  expect(result.stdout).toBe(' 404');

  await expect(readFile(join(ctx.directory, 'requests'), 'utf8')).resolves.toBe(
    '404 127.0.0.1 /../outside\n',
  );
});

test('it answers a fault s status for its count of gets then the file', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.directory, 'root/pool'));
  await writeFile(join(ctx.directory, 'root/pool/stub.deb'), 'deb\n');
  await writeFile(join(ctx.directory, 'faults'), '503 2 /pool/stub.deb\n');

  const url = await ctx.start();
  const first = await run([...ctx.curl, `${url}/pool/stub.deb`]);
  const second = await run([...ctx.curl, `${url}/pool/stub.deb`]);
  const third = await run([...ctx.curl, `${url}/pool/stub.deb`]);

  expect([first.stdout, second.stdout, third.stdout]).toStrictEqual([' 503', ' 503', 'deb\n 200']);

  await expect(readFile(join(ctx.directory, 'requests'), 'utf8')).resolves.toBe(
    '503 127.0.0.1 /pool/stub.deb\n503 127.0.0.1 /pool/stub.deb\n200 127.0.0.1 /pool/stub.deb\n',
  );
});

test('it answers a fault s status for every get with all', async () => {
  const ctx = await setupTest();

  await mkdir(join(ctx.directory, 'root/pool'));
  await writeFile(join(ctx.directory, 'root/pool/stub.deb'), 'deb\n');
  await writeFile(join(ctx.directory, 'faults'), '502 all /pool/stub.deb\n');

  const url = await ctx.start();
  const first = await run([...ctx.curl, `${url}/pool/stub.deb`]);
  const second = await run([...ctx.curl, `${url}/pool/stub.deb`]);

  expect([first.stdout, second.stdout]).toStrictEqual([' 502', ' 502']);

  await expect(readFile(join(ctx.directory, 'requests'), 'utf8')).resolves.toBe(
    '502 127.0.0.1 /pool/stub.deb\n502 127.0.0.1 /pool/stub.deb\n',
  );
});

test('it refuses another method and records it as unexpected', async () => {
  const ctx = await setupTest();
  const url = await ctx.start();
  const result = await run([...ctx.curl, '-X', 'POST', `${url}/ubuntu/dists/noble/Release`]);

  expect(result.stdout).toBe('stub-apt-archive: unexpected POST /ubuntu/dists/noble/Release 500');

  await expect(readFile(join(ctx.directory, 'unexpected'), 'utf8')).resolves.toBe(
    'POST /ubuntu/dists/noble/Release\n',
  );

  const entries = await readdir(ctx.directory);

  expect(entries.toSorted()).toStrictEqual(['root', 'unexpected']);
});
