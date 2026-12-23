import { expect, test } from 'bun:test';
import path from 'node:path';
import { createImpClient } from '@impz/client';
import { createTempDir, writeTreeFiles } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { startScriptsImpd } from './start-scripts-impd.ts';

function setupTest() {
  const impd = startScriptsImpd();
  const client = createImpClient({ url: impd.url, token: impd.token });
  const folder = createTempDir('start-scripts-impd');

  return {
    impd,
    client,
    folder: folder.path,
    modulePath: JSON.stringify(path.join(import.meta.dir, 'start-scripts-impd.ts')),
  };
}

test('#startScriptsImpd lists each call a test makes, with the name and ref of an add', async () => {
  const ctx = setupTest();

  await ctx.client.images.list();

  await expect(
    ctx.client.images.add({ name: 'nixie-fetch', ref: 'ghcr.io/zgeoff/nixie-fetch@sha256:aa' }),
  ).rejects.toBeInstanceOf(Error);

  expect(ctx.impd.calls).toStrictEqual([
    'images/list',
    'images/add nixie-fetch ghcr.io/zgeoff/nixie-fetch@sha256:aa',
  ]);
});

test.each(['first', 'second'])(
  '#startScriptsImpd starts the %s of two tests with no image, fault or call from the other',
  async () => {
    const ctx = setupTest();

    const before = await ctx.client.images.list();

    await ctx.impd.seedImage('nixie-fetch');

    ctx.impd.fail('images/add', { code: 'FORBIDDEN', status: 403 });

    expect(before).toStrictEqual([]);
    expect(ctx.impd.calls).toStrictEqual(['images/list']);
  },
);

test('#startScriptsImpd lists a request with a refused token, and leaves it out of the calls', async () => {
  const ctx = setupTest();
  const refused = createImpClient({ url: ctx.impd.url, token: 'another-token' });

  const [listed] = await Promise.allSettled([refused.images.list()]);

  expect({
    listed,
    calls: ctx.impd.calls,
    requests: ctx.impd.requests.map((request) => [request.path, request.authorization]),
  }).toStrictEqual({
    listed: { status: 'rejected', reason: expect.objectContaining({ code: 'UNAUTHORIZED' }) },
    calls: [],
    requests: [['/rpc/images/list', 'Bearer another-token']],
  });
});

test('#startScriptsImpd lists a request with no token', async () => {
  const ctx = setupTest();

  await fetch(`${ctx.impd.url}/health`);

  expect(ctx.impd.requests.map((request) => [request.path, request.authorization])).toStrictEqual([
    ['/health', null],
  ]);
});

test.each(['first', 'second'])(
  '#startScriptsImpd starts the %s of two tests with no image the other added',
  async () => {
    const ctx = setupTest();

    ctx.impd.stubImage(
      'ghcr.io/zgeoff/nixie-fetch@sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa',
      { digest: 'sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa' },
    );

    const before = await ctx.client.images.list();

    await ctx.client.images.add({
      name: 'nixie-fetch',
      ref: 'ghcr.io/zgeoff/nixie-fetch@sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa',
    });

    expect(before).toStrictEqual([]);
  },
);

test('#startScriptsImpd adds an image from a stubbed reference, outside the calls it lists', async () => {
  const ctx = setupTest();

  ctx.impd.stubImage(
    'ghcr.io/zgeoff/nixie-fetch@sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa',
    { digest: 'sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa' },
  );

  await ctx.impd.client.images.add({
    name: 'nixie-fetch',
    ref: 'ghcr.io/zgeoff/nixie-fetch@sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa',
  });

  const held = await ctx.client.images.list();

  expect({
    digest: held.find((image) => image.name === 'nixie-fetch')?.digest,
    calls: ctx.impd.calls,
  }).toStrictEqual({
    digest: 'sha256:77aa88bb99cc00dd11ee22ff33004455667788990011223344556677889900aa',
    calls: ['images/list'],
  });
});

test('#startScriptsImpd answers a fault the test sets', async () => {
  const ctx = setupTest();

  ctx.impd.fail('images/list', { code: 'FORBIDDEN', status: 403 });

  await expect(ctx.client.images.list()).rejects.toMatchObject({ code: 'FORBIDDEN' });
});

// each case runs a test file of its own under bun, in a folder with no bunfig, so the root preload
// stays out; bun's --timeout sets its default hook limit, so 200 ms stands in for bun's 5 s
test('#startSharedScriptsImpdPerFile runs the tests of a file whose impd starts past the default hook limit', async () => {
  const ctx = setupTest();

  await writeTreeFiles(ctx.folder, {
    'slow.test.ts': `
      import { test } from 'bun:test';
      import { startSharedScriptsImpdPerFile } from ${ctx.modulePath};

      startSharedScriptsImpdPerFile(async () => {
        await Bun.sleep(400);

        return {
          client: { tokens: { create: async () => ({ secret: 'fixture' }) } },
          stop: async () => console.log('impd stopped'),
        };
      });

      test('it runs', () => {});
    `,
  });

  const result = await run(['bun', 'test', '--timeout', '200', './slow.test.ts'], {
    cwd: ctx.folder,
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: expect.toEndWith(')\nimpd stopped\n'),
    stderr: expect.toInclude('1 pass\n 0 fail'),
  });
});

test('#startSharedScriptsImpdPerFile fails the file with an error that names the impd start when the impd never starts', async () => {
  const ctx = setupTest();

  await writeTreeFiles(ctx.folder, {
    'stuck.test.ts': `
      import { test } from 'bun:test';
      import { startSharedScriptsImpdPerFile } from ${ctx.modulePath};

      startSharedScriptsImpdPerFile(() => new Promise(() => {}), 300);

      test('it runs', () => {});
    `,
  });

  const result = await run(['bun', 'test', './stuck.test.ts'], { cwd: ctx.folder });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: expect.toStartWith('bun test v'),
    stderr: expect.toInclude('error: the shared impd did not start within 0.3 s'),
  });
});
