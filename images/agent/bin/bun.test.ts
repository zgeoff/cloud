import { expect, test } from 'bun:test';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from '../../../scripts/src/test-utils/run-bash-script.ts';

// lays out a fake /opt/bun with Bun 1.4.2 and 1.4.3, the default linked to 1.4.3, and bun and
// bunx linked to the shim, as /usr/local/bin/bun and bunx are in the image
async function setupTest() {
  const temp = createTempDir('bun-shim-');
  const root = join(temp.path, 'opt');
  const image = join(temp.path, 'usr-bin');
  const repo = join(temp.path, 'repo');
  const script = join(temp.path, 'run.sh');
  const shim = join(import.meta.dir, 'bun.sh');

  // the shim's own shebang is sh, which CI's runner links to dash, as the guest does
  await writeFile(script, 'exec sh "$@"\n');
  await mkdir(join(repo, 'sub'), { recursive: true });
  await mkdir(image);
  await mkdir(join(root, '1.4.2'), { recursive: true });
  await mkdir(join(root, '1.4.3'));
  await symlink(join(root, '1.4.3'), join(root, 'default'));
  await symlink(shim, join(image, 'bun'));
  await symlink(shim, join(image, 'bunx'));

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script,
    root,
    repo,
    bun: join(image, 'bun'),
    bunx: join(image, 'bunx'),
    older: join(root, '1.4.2'),
    newer: join(root, '1.4.3'),
    commands: ['sh', 'tr', 'readlink'],
    env: { AGENT_BUN_ROOT: root },
  };
}

test('it runs the version that the folder s bun version pins', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.older, 'bun', { answers: [{ args: [], stdout: '1.4.2\n' }] });
  createStubBin(ctx.newer, 'bun', { answers: [{ args: [], exitCode: 0 }] });

  await writeFile(join(ctx.repo, '.bun-version'), '1.4.2\n');

  const result = await runBashScript({ ...ctx, args: [ctx.bun, '--version'], cwd: ctx.repo });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '1.4.2\n', stderr: '' });

  expect(
    readStubCalls(ctx.older).map((call) => ({ name: call.name, argv: call.argv, cwd: call.cwd })),
  ).toStrictEqual([{ name: 'bun', argv: ['--version'], cwd: ctx.repo }]);

  expect(readStubCalls(ctx.newer)).toStrictEqual([]);
});

test('it runs the version that the nearest bun version above the folder pins', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.older, 'bun', { answers: [{ args: [], exitCode: 0 }] });
  createStubBin(ctx.newer, 'bun', { answers: [{ args: [], exitCode: 0 }] });

  await writeFile(join(ctx.tempDirectory, '.bun-version'), '1.4.3\n');
  await writeFile(join(ctx.repo, '.bun-version'), '1.4.2\n');

  const result = await runBashScript({
    ...ctx,
    args: [ctx.bun, 'test', 'a.test.ts'],
    cwd: join(ctx.repo, 'sub'),
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.older).map((call) => ({ name: call.name, argv: call.argv, cwd: call.cwd })),
  ).toStrictEqual([{ name: 'bun', argv: ['test', 'a.test.ts'], cwd: join(ctx.repo, 'sub') }]);

  expect(readStubCalls(ctx.newer)).toStrictEqual([]);
});

test('it runs the pinned version s bunx when called as bunx', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.older, 'bunx', { answers: [{ args: [] }] });
  createStubBin(ctx.newer, 'bunx', { answers: [{ args: [] }] });

  await writeFile(join(ctx.repo, '.bun-version'), '1.4.2\n');

  const result = await runBashScript({
    ...ctx,
    args: [ctx.bunx, 'oxlint', '--fix'],
    cwd: ctx.repo,
  });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.older).map((call) => ({ name: call.name, argv: call.argv, cwd: call.cwd })),
  ).toStrictEqual([{ name: 'bunx', argv: ['oxlint', '--fix'], cwd: ctx.repo }]);

  expect(readStubCalls(ctx.newer)).toStrictEqual([]);
});

test('it reads a pin with a leading v and a crlf line end', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.older, 'bun', { answers: [{ args: [], exitCode: 0 }] });
  createStubBin(ctx.newer, 'bun', { answers: [{ args: [], exitCode: 0 }] });

  await writeFile(join(ctx.repo, '.bun-version'), 'v1.4.2\r\n');

  const result = await runBashScript({ ...ctx, args: [ctx.bun, '--version'], cwd: ctx.repo });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.older).map((call) => ({ name: call.name, argv: call.argv, cwd: call.cwd })),
  ).toStrictEqual([{ name: 'bun', argv: ['--version'], cwd: ctx.repo }]);

  expect(readStubCalls(ctx.newer)).toStrictEqual([]);
});

test('it runs the default without a bun version', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.older, 'bun', { answers: [{ args: [], exitCode: 0 }] });
  createStubBin(ctx.newer, 'bun', { answers: [{ args: [], exitCode: 0 }] });

  const result = await runBashScript({ ...ctx, args: [ctx.bun, '--version'], cwd: ctx.repo });

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  expect(
    readStubCalls(ctx.newer).map((call) => ({ name: call.name, argv: call.argv, cwd: call.cwd })),
  ).toStrictEqual([{ name: 'bun', argv: ['--version'], cwd: ctx.repo }]);

  expect(readStubCalls(ctx.older)).toStrictEqual([]);
});

test('it runs the default and names both versions for a pin the image lacks', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.older, 'bun', { answers: [{ args: [], exitCode: 0 }] });
  createStubBin(ctx.newer, 'bun', { answers: [{ args: [], exitCode: 0 }] });

  await writeFile(join(ctx.repo, '.bun-version'), '1.4.4\n');

  const result = await runBashScript({
    ...ctx,
    args: [ctx.bun, '--version'],
    cwd: join(ctx.repo, 'sub'),
  });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: `bun: ${ctx.repo}/.bun-version pins Bun 1.4.4, which this image lacks; running 1.4.3\n`,
  });

  expect(
    readStubCalls(ctx.newer).map((call) => ({ name: call.name, argv: call.argv, cwd: call.cwd })),
  ).toStrictEqual([{ name: 'bun', argv: ['--version'], cwd: join(ctx.repo, 'sub') }]);

  expect(readStubCalls(ctx.older)).toStrictEqual([]);
});

test('it runs the default for a pin that names a folder outside the root', async () => {
  const ctx = await setupTest();

  const outside = join(ctx.tempDirectory, 'outside');

  createStubBin(outside, 'bun', { answers: [{ args: [], exitCode: 0 }] });
  createStubBin(ctx.older, 'bun', { answers: [{ args: [], exitCode: 0 }] });
  createStubBin(ctx.newer, 'bun', { answers: [{ args: [], exitCode: 0 }] });

  await writeFile(join(ctx.repo, '.bun-version'), '../outside\n');

  const result = await runBashScript({ ...ctx, args: [ctx.bun, '--version'], cwd: ctx.repo });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: '',
    stderr: `bun: ${ctx.repo}/.bun-version pins '../outside', which is no version; running the image's default Bun\n`,
  });

  expect(
    readStubCalls(ctx.newer).map((call) => ({ name: call.name, argv: call.argv, cwd: call.cwd })),
  ).toStrictEqual([{ name: 'bun', argv: ['--version'], cwd: ctx.repo }]);

  expect(readStubCalls(outside)).toStrictEqual([]);
});

test('it passes on the exit status and output of the bun it runs', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.older, 'bun', { answers: [{ args: [], exitCode: 1, stderr: '1 fail\n' }] });

  await writeFile(join(ctx.repo, '.bun-version'), '1.4.2\n');

  const result = await runBashScript({ ...ctx, args: [ctx.bun, 'test'], cwd: ctx.repo });

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: '1 fail\n' });
});
