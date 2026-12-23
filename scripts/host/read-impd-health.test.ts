import { expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runProcess } from '../run-process.ts';
import { startScriptsImpd } from '../src/test-utils/start-scripts-impd.ts';

async function setupTest() {
  const temp = createTempDir('read-impd-health-');
  const home = join(temp.path, 'home');

  await mkdir(home);

  const script = await readFile(new URL('read-impd-health.sh', import.meta.url), 'utf8');

  const impd = startScriptsImpd();

  return {
    home,
    impd,
    port: new URL(impd.url).port,

    // ssh sends the script on stdin to `bash -s`, so `-s` stands where a script's path would
    run: {
      script: '-s',
      stdin: script,
      stubDirectory: join(temp.path, 'bin'),
      tempDirectory: temp.path,
      commands: ['curl', 'env', 'head', 'mktemp', 'rm'],
    },
  };
}

test('it prints the status and then impd’s body for an impd that is ready', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx.run, args: ['--', ctx.port], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '200\n{"status":"ok","ready":true,"warnings":[]}',
    stderr: '',
  });

  expect(ctx.impd.requests).toStrictEqual([
    { method: 'GET', path: '/health', authorization: null, body: '' },
  ]);
});

test('it prints the status and then impd’s body for an impd that is not ready', async () => {
  const ctx = await setupTest();

  ctx.impd.fail('/health', { status: 503, body: { ready: false } });

  const result = await runBashScript({ ...ctx.run, args: ['--', ctx.port], env: {} });

  expect(result.stdout).toBe('503\n{"ready":false}');
});

test('it prints only the first 64 KiB of a body of 70,000 bytes', async () => {
  const ctx = await setupTest();

  ctx.impd.fail('/health', { status: 200, body: 'x'.repeat(70_000) });

  const result = await runBashScript({ ...ctx.run, args: ['--', ctx.port], env: {} });

  expect(result.stdout).toBe(`200\n${'x'.repeat(65_536)}`);
});

test('it prints 000 and no body when nothing answers on the port', async () => {
  const ctx = await setupTest();
  const result = await runBashScript({ ...ctx.run, args: ['--', '1'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '000\n',
    stderr: '',
  });
});

test('it keeps a proxy variable and a .curlrc off its request', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.home, '.curlrc'), 'proxy = "http://127.0.0.1:1"\n');

  const result = await runBashScript({
    ...ctx.run,
    args: ['--', ctx.port],
    env: { http_proxy: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1' },
  });

  expect(result.stdout).toBe('200\n{"status":"ok","ready":true,"warnings":[]}');
});

test('it sends a plain curl under the same .curlrc and proxy to the dead proxy', async () => {
  const ctx = await setupTest();

  await writeFile(join(ctx.home, '.curlrc'), 'proxy = "http://127.0.0.1:1"\n');

  const result = await runProcess(
    ['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', `http://127.0.0.1:${ctx.port}/health`],
    {
      env: {
        PATH: process.env['PATH'],
        HOME: ctx.home,
        http_proxy: 'http://127.0.0.1:1',
        ALL_PROXY: 'http://127.0.0.1:1',
      },
    },
  );

  expect(result.stdout.toString()).toBe('000');
  expect(ctx.impd.requests).toStrictEqual([]);
});
