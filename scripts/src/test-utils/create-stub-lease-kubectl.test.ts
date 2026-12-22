import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLeaseKubectl } from './create-stub-lease-kubectl.ts';
import { runBashScript } from './run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('create-stub-lease-kubectl-');
  const script = join(temp.path, 'run.sh');
  const storeDirectory = join(temp.path, "the kettle's store");

  await writeFile(script, 'kubectl "$@"\n');
  await mkdir(join(storeDirectory, 'kube-system'), { recursive: true });

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script,
    storeDirectory,
    commands: [],
    env: {},
  };
}

test('it serves a lease from the store and logs the call', async () => {
  const ctx = await setupTest();

  const kubectl = createStubLeaseKubectl(ctx.stubDirectory, ctx);

  await writeFile(join(ctx.storeDirectory, 'kube-system', 'kettle.json'), '{"kind":"Lease"}\n');

  const result = await runBashScript({
    ...ctx,
    args: [
      '--request-timeout=30s',
      '--namespace',
      'kube-system',
      'get',
      'lease',
      'kettle',
      '--output',
      'json',
    ],
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '{"kind":"Lease"}\n', stderr: '' });

  expect(kubectl.readCalls().map((call) => call.argv)).toStrictEqual([
    [
      '--request-timeout=30s',
      '--namespace',
      'kube-system',
      'get',
      'lease',
      'kettle',
      '--output',
      'json',
    ],
  ]);
});

test('it refuses a call that the lease server does not model', async () => {
  const ctx = await setupTest();

  createStubLeaseKubectl(ctx.stubDirectory, ctx);

  const result = await runBashScript({ ...ctx, args: ['--request-timeout=30s', 'version'] });

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: --request-timeout=… version\n',
  });
});
