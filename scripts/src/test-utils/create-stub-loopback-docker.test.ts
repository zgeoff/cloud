import { expect, onTestFinished, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runBashScript } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubLoopbackDocker } from './create-stub-loopback-docker.ts';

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

  await writeFile(ctx.script, 'docker run --rm example.invalid/none\n');

  const socket = `${sockets}/docker.sock`;

  const result = await runBashScript({ ...ctx, env: { DOCKER_HOST: `unix://${socket}` } });

  // docker 28.0.4, on CI's ubuntu-24.04 runner image 20261004, and 29.7.2 word the error
  // differently
  expect(result).toBeOneOf([
    {
      exitCode: 125,
      stdout: '',
      stderr: `docker: Cannot connect to the Docker daemon at unix://${socket}. Is the docker daemon running?\n\nRun 'docker run --help' for more information\n`,
    },
    {
      exitCode: 1,
      stdout: '',
      stderr: `failed to connect to the docker API at unix://${socket}; check if the path is correct and if the daemon is running: dial unix ${socket}: connect: no such file or directory\n`,
    },
  ]);
});

test('it hands a pull to the real docker, which asks only the missing daemon', async () => {
  const ctx = setupTest();
  const sockets = mkdtempSync('/tmp/sw-');

  onTestFinished(() => {
    rmSync(sockets, { recursive: true, force: true });
  });

  createStubLoopbackDocker(ctx.stubDirectory, sockets);

  // a tagged image, so docker prints no default tag on stdout
  await writeFile(ctx.script, 'docker pull example.invalid/none:1\n');

  const socket = `${sockets}/docker.sock`;

  const result = await runBashScript({ ...ctx, env: { DOCKER_HOST: `unix://${socket}` } });

  // docker 28.0.4, on CI's ubuntu-24.04 runner image 20261004, and 29.8.2 (2026-12-26) word the
  // error differently
  expect(result).toBeOneOf([
    {
      exitCode: 1,
      stdout: '',
      stderr: `Cannot connect to the Docker daemon at unix://${socket}. Is the docker daemon running?\n`,
    },
    {
      exitCode: 1,
      stdout: '',
      stderr: `failed to connect to the docker API at unix://${socket}; check if the path is correct and if the daemon is running: dial unix ${socket}: connect: no such file or directory\n`,
    },
  ]);
});

test.each([
  { name: 'no host', host: '' },
  { name: 'a socket elsewhere', host: 'unix:///nonexistent/docker.sock' },
  { name: 'a tcp host', host: 'tcp://127.0.0.1:1' },
])('it refuses $name', async (row) => {
  const ctx = setupTest();

  createStubLoopbackDocker(ctx.stubDirectory, ctx.tempDirectory);

  await writeFile(ctx.script, 'docker run --rm example.invalid/none\n');

  const result = await runBashScript({ ...ctx, env: { DOCKER_HOST: row.host } });

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: docker run --rm example.invalid/none (DOCKER_HOST=${row.host})\n`,
  });
});

test('it refuses a path that climbs out of the named folder', async () => {
  const ctx = setupTest();

  createStubLoopbackDocker(ctx.stubDirectory, ctx.tempDirectory);

  await writeFile(ctx.script, 'docker run --rm example.invalid/none\n');

  const host = `unix://${ctx.tempDirectory}/../docker.sock`;

  const result = await runBashScript({ ...ctx, env: { DOCKER_HOST: host } });

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: docker run --rm example.invalid/none (DOCKER_HOST=${host})\n`,
  });
});

test('it refuses an image call other than inspect, even with a socket in the named folder', async () => {
  const ctx = setupTest();

  createStubLoopbackDocker(ctx.stubDirectory, ctx.tempDirectory);

  await writeFile(ctx.script, 'docker image push example.invalid/none:1\n');

  const host = `unix://${ctx.tempDirectory}/docker.sock`;

  const result = await runBashScript({ ...ctx, env: { DOCKER_HOST: host } });

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: docker image push example.invalid/none:1 (DOCKER_HOST=${host})\n`,
  });
});

test('it refuses a --host before the subcommand, even with a socket in the named folder', async () => {
  const ctx = setupTest();

  createStubLoopbackDocker(ctx.stubDirectory, ctx.tempDirectory);

  await writeFile(ctx.script, 'docker --host tcp://127.0.0.1:1 run --rm example.invalid/none\n');

  const host = `unix://${ctx.tempDirectory}/docker.sock`;

  const result = await runBashScript({ ...ctx, env: { DOCKER_HOST: host } });

  expect(result).toStrictEqual({
    exitCode: 97,
    stdout: '',
    stderr: `unexpected: docker --host tcp://127.0.0.1:1 run --rm example.invalid/none (DOCKER_HOST=${host})\n`,
  });
});
