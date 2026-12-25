import { expect, test } from 'bun:test';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { topology } from '@zgeoff/cloud-topology';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

async function setupTest() {
  const temp = createTempDir('print-geoffcloud-address-');

  await mkdir(join(temp.path, 'scripts'));
  await mkdir(join(temp.path, 'packages', 'topology'), { recursive: true });

  await copyFile(
    join(import.meta.dir, 'print-geoffcloud-address.sh'),
    join(temp.path, 'scripts', 'print-geoffcloud-address.sh'),
  );

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    cwd: temp.path,
    script: 'scripts/print-geoffcloud-address.sh',
    args: [],
    commands: ['dirname', 'jq'],
    env: {},
    constantsPath: join(temp.path, 'packages', 'topology', 'constants.json'),
  };
}

test('it prints the address that the topology package exports', async () => {
  const ctx = await setupTest();

  const result = await runBashScript({
    ...ctx,
    script: join(import.meta.dir, 'print-geoffcloud-address.sh'),
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${topology.tailnet.nodes.geoffcloud.address}\n`,
    stderr: '',
  });
});

test('it reads the constants file of its own checkout', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.constantsPath,
    '{"tailnet":{"nodes":{"geoffcloud":{"address":"100.64.0.7"}}}}\n',
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '100.64.0.7\n', stderr: '' });
});

test('it fails, naming the address, when the constants file holds none', async () => {
  const ctx = await setupTest();

  await writeFile(ctx.constantsPath, '{"tailnet":{"nodes":{}}}\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 5,
    stdout: '',
    stderr: expect.toInclude('the topology holds no tailnet address for geoffcloud'),
  });
});

test('it fails, printing no address, when the constants file is missing', async () => {
  const ctx = await setupTest();
  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: expect.toInclude('constants.json'),
  });
});

test('it prints the address of the node it is named', async () => {
  const ctx = await setupTest();

  await writeFile(
    ctx.constantsPath,
    '{"tailnet":{"nodes":{"geoffcloudHome":{"address":"100.64.0.8"}}}}\n',
  );

  const result = await runBashScript({ ...ctx, args: ['geoffcloudHome'] });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '100.64.0.8\n', stderr: '' });
});
