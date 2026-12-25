import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubKubeconfigOp } from './create-stub-kubeconfig-op.ts';

async function setupTest() {
  const temp = createTempDir('create-stub-kubeconfig-op-');
  const script = join(temp.path, 'run.sh');
  const vaultDirectory = join(temp.path, 'vault');

  // the pipe op needs for `-`
  await writeFile(script, 'cat | op "$@"\n');
  await mkdir(join(vaultDirectory, 'deploy'), { recursive: true });

  return {
    fileStdinScript: join(temp.path, 'run-with-file-stdin.sh'),
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script,
    vaultDirectory,
    document: join(vaultDirectory, 'deploy', 'kettle', 'kettle.yaml'),
  };
}

test('it prints an item it holds', async () => {
  const ctx = await setupTest();

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await mkdir(join(ctx.vaultDirectory, 'deploy', 'kettle'));

  const result = await runBashScript({
    ...ctx,
    args: ['item', 'get', 'kettle', '--vault', 'deploy'],
    commands: ['cat'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      'ID:          fixture-item-id\nTitle:       kettle\nVault:       deploy (fixture-vault-id)\nCategory:    DOCUMENT\n',
    stderr: '',
  });
});

test('it creates a document from stdin and prints its JSON', async () => {
  const ctx = await setupTest();

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  const result = await runBashScript({
    ...ctx,
    args: [
      'document',
      'create',
      '--vault',
      'deploy',
      '--title',
      'kettle',
      '--file-name',
      'kettle.yaml',
      '-',
    ],
    commands: ['cat'],
    env: {},
    stdin: 'water: boiled\n\n',
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout:
      '{"uuid":"fixture-item-id","createdAt":"2026-10-07T12:00:00Z","updatedAt":"2026-10-07T12:00:00Z","vaultUuid":"fixture-vault-id"}\n',
    stderr: '',
  });

  const document = await Bun.file(ctx.document).text();

  expect(document).toBe('water: boiled\n\n');
});

test("it replaces a document's file from stdin", async () => {
  const ctx = await setupTest();

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await mkdir(join(ctx.vaultDirectory, 'deploy', 'kettle'));
  await writeFile(ctx.document, 'water: cold\n');

  const result = await runBashScript({
    ...ctx,
    args: ['document', 'edit', 'kettle', '--vault', 'deploy', '--file-name', 'kettle.yaml', '-'],
    commands: ['cat'],
    env: {},
    stdin: 'water: boiled\n',
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const document = await Bun.file(ctx.document).text();

  expect(document).toBe('water: boiled\n');
});

test('it refuses a document whose stdin is not a pipe, and writes nothing', async () => {
  const ctx = await setupTest();

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await mkdir(join(ctx.vaultDirectory, 'deploy', 'kettle'));
  await writeFile(ctx.fileStdinScript, 'op "$@" < "$0"\n');

  const result = await runBashScript({
    ...ctx,
    script: ctx.fileStdinScript,
    args: ['document', 'edit', 'kettle', '--vault', 'deploy', '--file-name', 'kettle.yaml', '-'],
    commands: ['cat'],
    env: {},
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: '[ERROR] 2026/10/07 12:00:00 expected data on stdin but none found\n',
  });

  expect(existsSync(ctx.document)).toBeFalse();
});

test.each([
  { call: 'get of a missing item', args: ['item', 'get', 'kettle', '--vault', 'deploy'] },
  {
    call: 'edit of a missing item',
    args: ['document', 'edit', 'kettle', '--vault', 'deploy', '--file-name', 'kettle.yaml', '-'],
  },
])("it fails a $call with op's error and exit 1", async (row) => {
  const ctx = await setupTest();

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  const result = await runBashScript({ ...ctx, args: row.args, commands: ['cat'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '[ERROR] 2026/10/07 12:00:00 "kettle" isn\'t an item in the "deploy" vault. Specify the item with its UUID, name, or domain.\n',
  });
});

test.each([
  {
    call: 'create',
    args: [
      'document',
      'create',
      '--vault',
      'cellar',
      '--title',
      'kettle',
      '--file-name',
      'kettle.yaml',
      '-',
    ],
  },
  { call: 'item get', args: ['item', 'get', 'kettle', '--vault', 'cellar'] },
  {
    call: 'edit',
    args: ['document', 'edit', 'kettle', '--vault', 'cellar', '--file-name', 'kettle.yaml', '-'],
  },
])("it fails a $call in a missing vault with op's error and exit 1", async (row) => {
  const ctx = await setupTest();

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  const result = await runBashScript({ ...ctx, args: row.args, commands: ['cat'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '[ERROR] 2026/10/07 12:00:00 "cellar" isn\'t a vault in this account. Specify the vault with its ID or name.\n',
  });
});

test.each([
  {
    call: 'edit',
    args: ['document', 'edit', 'kettle', '--vault', 'deploy', '--file-name', 'kettle.yaml', '-'],
    failAt: 'document-edit' as const,
  },
  {
    call: 'create',
    args: [
      'document',
      'create',
      '--vault',
      'deploy',
      '--title',
      'kettle',
      '--file-name',
      'kettle.yaml',
      '-',
    ],
    failAt: 'document-create' as const,
  },
])("it fails a rate-limited $call with op's error and writes nothing", async (row) => {
  const ctx = await setupTest();

  createStubKubeconfigOp(ctx.stubDirectory, { ...ctx, failAt: row.failAt });

  const result = await runBashScript({
    ...ctx,
    args: row.args,
    commands: ['cat'],
    env: {},
    stdin: 'water: boiled\n',
  });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      "[ERROR] 2026/10/07 12:00:00 (429) Too Many Requests: You've reached the maximum number of this type of requests this service account is allowed to make. Please retry in 59 minutes or try other requests.\n",
  });

  expect(existsSync(ctx.document)).toBeFalse();
});

test('it fails closed with exit 97 on creating a title the vault holds', async () => {
  const ctx = await setupTest();

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  await mkdir(join(ctx.vaultDirectory, 'deploy', 'kettle'));

  const args = [
    'document',
    'create',
    '--vault',
    'deploy',
    '--title',
    'kettle',
    '--file-name',
    'kettle.yaml',
    '-',
  ];

  const result = await runBashScript({ ...ctx, args, commands: ['cat'], env: {} });

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: ${args.join(' ')}\n`,
  });
});

test('it fails closed with exit 97 on any other call', async () => {
  const ctx = await setupTest();

  createStubKubeconfigOp(ctx.stubDirectory, ctx);

  const result = await runBashScript({
    ...ctx,
    args: ['vault', 'list'],
    commands: ['cat'],
    env: {},
  });

  expect(result).toStrictEqual({ exitCode: 97, stdout: '', stderr: 'unexpected: vault list\n' });
});
