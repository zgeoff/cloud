import { expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubGhReleaseDownload } from './create-stub-gh-release-download.ts';
import { runBashScript } from './run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('create-stub-gh-release-download-');
  const source = join(temp.path, 'source');

  await writeFile(source, 'an asset\n');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(temp.path, 'run.sh'),
    args: [],
    commands: ['cat', 'cp', 'mkdir'],
    env: {},
    source,
  };
}

test('it copies each asset into the folder the call names', async () => {
  const ctx = await setupTest();

  createStubGhReleaseDownload(ctx.stubDirectory, {
    tag: 'v1.0.0',
    repo: 'example/tool',
    assets: { tool: ctx.source, sums: ctx.source },
  });

  await writeFile(
    ctx.script,
    'mkdir out\ngh release download v1.0.0 -R example/tool -p tool -p sums -D out\ncat out/tool out/sums\n',
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'an asset\nan asset\n', stderr: '' });
});

test('it fails when it cannot copy one of several assets', async () => {
  const ctx = await setupTest();

  createStubGhReleaseDownload(ctx.stubDirectory, {
    tag: 'v1.0.0',
    repo: 'example/tool',
    assets: { tool: join(ctx.tempDirectory, 'missing'), sums: ctx.source },
  });

  await writeFile(
    ctx.script,
    'mkdir out\ngh release download v1.0.0 -R example/tool -p tool -p sums -D out\n',
  );

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: expect.toEndWith('No such file or directory\n'),
  });
});

test('it refuses a download of another release, and logs it', async () => {
  const ctx = await setupTest();

  createStubGhReleaseDownload(ctx.stubDirectory, {
    tag: 'v1.0.0',
    repo: 'example/tool',
    assets: { tool: ctx.source },
  });

  await writeFile(ctx.script, 'gh release download v2.0.0 -R example/tool -p tool -D out\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: release download v2.0.0 -R example/tool -p tool -D out\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => [call.name, call.argv].flat()),
  ).toStrictEqual([
    ['gh', 'release', 'download', 'v2.0.0', '-R', 'example/tool', '-p', 'tool', '-D', 'out'],
  ]);
});
