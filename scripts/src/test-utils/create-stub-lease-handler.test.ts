import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLeaseHandler } from './create-stub-lease-handler.ts';

async function setupTest() {
  const temp = createTempDir('create-stub-lease-handler-');
  const storeDirectory = join(temp.path, 'store');

  await mkdir(join(storeDirectory, 'kube-system'), { recursive: true });

  return {
    lease: join(storeDirectory, 'kube-system', 'example-lock.json'),
    answer: createStubLeaseHandler(join(temp.path, 'bin'), storeDirectory),
  };
}

test('it answers a kubectl call from the leases in the store', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.lease, '{"kind":"Lease"}\n');

  const answer = await ctx.answer({
    argv: [
      'kubectl',
      '--request-timeout=30s',
      '--namespace',
      'kube-system',
      'get',
      'lease',
      'example-lock',
      '--output',
      'json',
    ],
    stdin: '',
    options: {},
  });

  expect(answer).toStrictEqual({ exitCode: 0, stdout: '{"kind":"Lease"}\n', stderr: '' });
});

test('it leaves a call of another program to the next handler', async () => {
  const ctx = await setupTest();
  const answer = await ctx.answer({ argv: ['op', 'read'], stdin: '', options: {} });

  expect(answer).toBeUndefined();
});
