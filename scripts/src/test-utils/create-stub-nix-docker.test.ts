import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubNixDocker } from './create-stub-nix-docker.ts';

function setupTest() {
  const temp = createTempDir('create-stub-nix-docker-');
  const source = join(temp.path, 'source');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(temp.path, 'run.sh'),
    args: [],
    commands: [],
    env: {},
    source,
    buildSaw: join(temp.path, 'build-saw'),
    build: `docker run -v "${source}":/src:ro nix build --no-link --print-out-paths path:.\n`,
  };
}

test('it copies what the build mounts and gives the build its answer', async () => {
  const ctx = setupTest();

  await mkdir(ctx.source);
  await writeFile(join(ctx.source, 'marker'), 'committed\n');

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: { stdout: 'built\n', stderr: 'warned\n' },
  });

  await writeFile(ctx.script, ctx.build);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: 'built\n', stderr: 'warned\n' });

  const saw = await Bun.file(join(ctx.buildSaw, 'marker')).text();

  expect(saw).toBe('committed\n');
});

test('it edits the named file before it reads what the build mounts', async () => {
  const ctx = setupTest();

  await mkdir(ctx.source);
  await writeFile(join(ctx.source, 'marker'), 'committed\n');

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    build: {},
    editDuringBuild: join(ctx.source, 'marker'),
  });

  await writeFile(ctx.script, ctx.build);

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });

  const saw = await Bun.file(join(ctx.buildSaw, 'marker')).text();

  expect(saw).toBe('edited\n');
});

test('it gives the copy its answer', async () => {
  const ctx = setupTest();

  createStubNixDocker(ctx.stubDirectory, {
    buildSaw: ctx.buildSaw,
    copy: { exitCode: 1, stderr: 'refused\n' },
  });

  await writeFile(ctx.script, 'docker run nix copy --to ssh://root@host /nix/store/x\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 1, stdout: '', stderr: 'refused\n' });
});

test('it holds the pinned image, so a look for the image passes', async () => {
  const ctx = setupTest();

  createStubNixDocker(ctx.stubDirectory, { buildSaw: ctx.buildSaw });

  await writeFile(ctx.script, 'docker image inspect nix:1\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({ exitCode: 0, stdout: '', stderr: '' });
});

test('it refuses a call it has no answer for, and logs it', async () => {
  const ctx = setupTest();
  const docker = createStubNixDocker(ctx.stubDirectory, { buildSaw: ctx.buildSaw });

  await writeFile(ctx.script, 'docker run nix copy --to ssh://root@host /nix/store/x\n');

  const result = await runBashScript(ctx);

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: 'unexpected: docker run nix copy --to ssh://root@host /nix/store/x\n',
  });

  expect(docker.readCalls().map((call) => call.argv)).toStrictEqual([
    ['run', 'nix', 'copy', '--to', 'ssh://root@host', '/nix/store/x'],
  ]);
});
