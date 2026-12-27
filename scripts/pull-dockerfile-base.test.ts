import { expect, mock, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildPullImageArgv } from './build-pull-image-argv.ts';
import { pullDockerfileBase, readDockerfileBase } from './pull-dockerfile-base.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';

async function setupTest(dockerfile: string, answer: Readonly<StubAnswer> = {}) {
  const path = join(createTempDir('pull-dockerfile-base-').path, 'Dockerfile');

  await writeFile(path, dockerfile);

  const stub = buildStubRunner(() => answer);
  const printErr = mock<(text: string) => void>();

  return {
    path,
    pull: (args: readonly string[]) =>
      pullDockerfileBase({ args, runAttached: stub.run, printErr }),
    readCalls: () => stub.calls.map((call) => call.argv),
    readPrinted: () => printErr.mock.calls.flat().join(''),
  };
}

test.each([
  ['a plain FROM line', 'FROM example/base:1@sha256:0a1b\n'],
  [
    'a lowercase, indented line',
    '# syntax=docker/dockerfile:1\n  from example/base:1@sha256:0a1b AS build\n',
  ],
  [
    'a --platform flag',
    'FROM --platform=linux/amd64 example/base:1@sha256:0a1b\nFROM example/other:2\n',
  ],
])('it reads the base of the first FROM line from %s', (_name, dockerfile) => {
  expect(readDockerfileBase(dockerfile)).toBe('example/base:1@sha256:0a1b');
});

test('it reads no base from a Dockerfile with no FROM line', () => {
  expect(readDockerfileBase('# FROM nothing\nRUN true\n')).toBeNull();
});

test("it pulls the Dockerfile's base through the pull script", async () => {
  const ctx = await setupTest('FROM example/base:1@sha256:0a1b\nRUN true\n');
  const exitCode = await ctx.pull([ctx.path]);

  expect({ exitCode, calls: ctx.readCalls(), printed: ctx.readPrinted() }).toStrictEqual({
    exitCode: 0,
    calls: [buildPullImageArgv('example/base:1@sha256:0a1b')],
    printed: '',
  });
});

test("it ends with the pull script's exit code when every pull fails", async () => {
  const ctx = await setupTest('FROM example/base:1@sha256:0a1b\n', { exitCode: 1 });
  const exitCode = await ctx.pull([ctx.path]);

  expect(exitCode).toBe(1);
});

test('it pulls nothing from a Dockerfile with no FROM line', async () => {
  const ctx = await setupTest('RUN true\n');
  const exitCode = await ctx.pull([ctx.path]);

  expect({ exitCode, calls: ctx.readCalls(), printed: ctx.readPrinted() }).toStrictEqual({
    exitCode: 1,
    calls: [],
    printed: `pull-dockerfile-base: ${ctx.path} names no base image in a FROM line\n`,
  });
});

test.each([[[]], [['a', 'b']]])('it prints its usage for the arguments %j', async (args) => {
  const ctx = await setupTest('FROM example/base:1@sha256:0a1b\n');
  const exitCode = await ctx.pull(args);

  expect({ exitCode, calls: ctx.readCalls(), printed: ctx.readPrinted() }).toStrictEqual({
    exitCode: 2,
    calls: [],
    printed: 'usage: pull-dockerfile-base.ts <Dockerfile>\n',
  });
});
