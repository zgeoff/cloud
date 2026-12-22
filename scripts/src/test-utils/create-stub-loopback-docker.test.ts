import { expect, onTestFinished, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLoopbackDocker } from './create-stub-loopback-docker.ts';
import { runBashScript } from './run-bash-script.ts';

function setupTest() {
  const temp = createTempDir('loopback-docker-');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(temp.path, 'run.sh'),
    args: [],
    commands: [],
    env: {},
  };
}

test('it hands a socket in the named folder to the real docker', async () => {
  const ctx = setupTest();

  // under /tmp: a socket path past 107 bytes makes docker 29.7.2 panic
  const sockets = mkdtempSync('/tmp/sw-');

  onTestFinished(() => {
    rmSync(sockets, { recursive: true, force: true });
  });

  createStubLoopbackDocker(ctx.stubDirectory, sockets);

  await writeFile(ctx.script, 'docker version --format x\n');

  const result = await runBashScript({
    ...ctx,
    env: { DOCKER_HOST: `unix://${sockets}/docker.sock` },
  });

  expect(result.stderr).toInclude(`${sockets}/docker.sock`);
});

test.each([
  { name: 'no host', host: '' },
  { name: 'a socket elsewhere', host: 'unix:///var/run/docker.sock' },
  { name: 'a tcp host', host: 'tcp://127.0.0.1:1' },
])('it refuses $name', async (row) => {
  const ctx = setupTest();

  createStubLoopbackDocker(ctx.stubDirectory, ctx.tempDirectory);

  await writeFile(ctx.script, 'docker version\n');

  const result = await runBashScript({ ...ctx, env: { DOCKER_HOST: row.host } });

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: docker version (DOCKER_HOST=${row.host})\n`,
  });
});

test('it refuses a path that climbs out of the named folder', async () => {
  const ctx = setupTest();

  createStubLoopbackDocker(ctx.stubDirectory, ctx.tempDirectory);

  await writeFile(ctx.script, 'docker version\n');

  const host = `unix://${ctx.tempDirectory}/../docker.sock`;

  const result = await runBashScript({ ...ctx, env: { DOCKER_HOST: host } });

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: docker version (DOCKER_HOST=${host})\n`,
  });
});
