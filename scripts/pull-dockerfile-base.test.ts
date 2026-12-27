import { expect, mock, test } from 'bun:test';
import { buildPullImageArgv } from './build-pull-image-argv.ts';
import { pullDockerfileBase } from './pull-dockerfile-base.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from './src/test-utils/build-stub-runner.ts';

// the runner answers each pull with the answer that a test sets, and the Dockerfiles live in memory
function setupTest() {
  const files = new Map<string, string>();

  const answers: StubAnswer[] = [];
  const stub = buildStubRunner(() => answers.at(-1) ?? {});
  const printErr = mock<(text: string) => void>();

  return {
    writeDockerfile: (path: string, text: string) => {
      files.set(path, text);
    },
    answerPulls: (answer: Readonly<StubAnswer>) => {
      answers.push(answer);
    },
    pull: (args: readonly string[]) =>
      pullDockerfileBase({
        args,
        readTextFile: (path) => Promise.resolve(files.get(path) ?? ''),
        runAttached: stub.run,
        printErr,
      }),
    readCalls: () => stub.calls.map((call) => call.argv),
    readPrinted: () => printErr.mock.calls.flat().join(''),
  };
}

test("it pulls the Dockerfile's base through the pull script", async () => {
  const ctx = setupTest();

  ctx.writeDockerfile('ctx/Dockerfile', 'FROM example/base:1@sha256:0a1b\nRUN true\n');

  const exitCode = await ctx.pull(['ctx/Dockerfile']);

  expect({ exitCode, calls: ctx.readCalls(), printed: ctx.readPrinted() }).toStrictEqual({
    exitCode: 0,
    calls: [buildPullImageArgv('example/base:1@sha256:0a1b')],
    printed: '',
  });
});

test("it ends with the pull script's exit code when every pull fails", async () => {
  const ctx = setupTest();

  ctx.writeDockerfile('ctx/Dockerfile', 'FROM example/base:1@sha256:0a1b\n');
  ctx.answerPulls({ exitCode: 1 });

  const exitCode = await ctx.pull(['ctx/Dockerfile']);

  expect(exitCode).toBe(1);
});

test('it pulls nothing for a Dockerfile it refuses, and prints why', async () => {
  const ctx = setupTest();

  ctx.writeDockerfile('ctx/Dockerfile', 'RUN true\n');

  const exitCode = await ctx.pull(['ctx/Dockerfile']);

  expect({ exitCode, calls: ctx.readCalls(), printed: ctx.readPrinted() }).toStrictEqual({
    exitCode: 1,
    calls: [],
    printed: 'pull-dockerfile-base: ctx/Dockerfile names no base image in a FROM line\n',
  });
});

test.each([[[]], [['a', 'b']], [['--unknown']], [['--unknown', 'ctx/Dockerfile']]])(
  'it prints its usage for the arguments %j',
  async (args) => {
    const ctx = setupTest();

    const exitCode = await ctx.pull(args);

    expect({ exitCode, calls: ctx.readCalls(), printed: ctx.readPrinted() }).toStrictEqual({
      exitCode: 2,
      calls: [],
      printed: 'usage: pull-dockerfile-base.ts <Dockerfile>\n',
    });
  },
);
