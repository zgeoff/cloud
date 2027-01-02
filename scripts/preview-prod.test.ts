import { expect, mock, test } from 'bun:test';
import { lstatSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { previewProd } from './preview-prod.ts';
import { probeDirectory } from './probe-directory.ts';
import { buildStubOpRunEnv } from './src/test-utils/build-stub-op-run-env.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';

async function setupTest() {
  const temp = createTempDir('preview-prod-');
  const program = join(temp.path, 'program');
  const runnerTemp = join(temp.path, 'runner');
  const answers: StubAnswer[] = [];
  const envFile = join(program, '.env');

  // what op's resolve answers, which a test may change before the run
  const resolved: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    ONIDEL_API_KEY: 'onidel-key-1234',
  };

  // the retry checks the folder it runs in on disk, and the plan lands in the runner's temp folder
  await mkdir(join(program, 'infra'), { recursive: true });
  await mkdir(runnerTemp);

  const runner = buildStubStreamedRunner(
    (call) => buildStubOpRunEnv(envFile, resolved)(call),
    () => answers.shift(),
  );

  return {
    runnerTemp,
    resolved,

    // what the SDK build, the provider build and the preview answer, in that order;
    // the stand-in answers op's resolve of the env file
    answers,
    calls: runner.calls,
    run: async (given: Readonly<{ program?: string; runnerTemp?: string }> = {}) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const exitCode = await previewProd({
        run: runner.run,
        clock: { sleep: () => Promise.resolve() },
        readText: (path) =>
          path === envFile
            ? Promise.resolve('ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n')
            : readFile(path, 'utf8'),
        probeDirectory,
        program,
        runnerTemp,
        githubActions: 'true',
        retryAttempts: '',
        retryDelay: '',
        printOut,
        printErr,
        ...given,
      });

      return {
        exitCode,
        stdout: printOut.mock.calls.flat().join(''),
        stderr: printErr.mock.calls.flat().join(''),
      };
    },

    // the calls the script makes
    build: { argv: ['bun', 'run', 'sdk:build'], options: { cwd: program } },
    provider: { argv: ['bun', 'run', 'provider:build'], options: { cwd: program } },
    mask: {
      argv: [
        'op',
        'run',
        '--no-masking',
        `--env-file=${envFile}`,
        '--',
        'bun',
        '--print',
        'JSON.stringify(process.env)',
      ],
      options: {},
    },

    // the masks on stdout with their count, and on stderr alone
    masks: `::add-mask::onidel-key-1234\nmask-deploy-secrets: masked 1 of the 1 values in ${envFile}\n`,
    errMasks: '::add-mask::onidel-key-1234\n',

    // in the environment op resolved, with no op run of its own, whose masking races
    preview: {
      argv: ['pulumi', 'preview', '--stack', 'prod', '--refresh', '--json'],
      options: { cwd: join(program, 'infra'), env: resolved },
    },
  };
}

test('it passes a preview with no error and keeps the plan out of the log', async () => {
  const ctx = await setupTest();

  ctx.answers.push(
    {
      stderr:
        '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
    },
    {},
    { stdout: '{"steps":[{"op":"update","newState":{"inputs":{"key":"state-1"}}}]}\n' },
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: ctx.masks,
    stderr: `$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n${ctx.errMasks}`,
  });

  const plan = await readFile(join(ctx.runnerTemp, 'plan.json'), 'utf8');

  expect(plan).toBe('{"steps":[{"op":"update","newState":{"inputs":{"key":"state-1"}}}]}\n');

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
    ctx.mask,
    ctx.preview,
  ]);
});

test('it fails with the preview s status and prints its error messages and no state', async () => {
  const ctx = await setupTest();

  ctx.answers.push(
    {},
    {},
    {
      stdout:
        '{"steps":[{"op":"delete","oldState":{"inputs":{"key":"state-1"}}}],"diagnostics":[{"severity":"warning","message":"a warning\\n"},{"severity":"error","message":"resource urn:a cannot be deleted because it is protected\\n"}]}\n',
      exitCode: 255,
    },
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: ctx.masks,
    stderr: `${ctx.errMasks}preview error: resource urn:a cannot be deleted because it is protected\nthe preview failed (exit 255)\n`,
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
    ctx.mask,
    ctx.preview,
  ]);
});

test('it fails with the preview s status when the preview fails before it prints a plan', async () => {
  const ctx = await setupTest();

  ctx.answers.push({}, {}, { stderr: 'error: no stack named prod\n', exitCode: 255 });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 255,
    stdout: ctx.masks,
    stderr: `${ctx.errMasks}error: no stack named prod\nthe preview failed (exit 255)\n`,
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
    ctx.mask,
    ctx.preview,
  ]);
});

test('it fails when the plan reports an error and the preview exits 0', async () => {
  const ctx = await setupTest();

  ctx.answers.push(
    {},
    {},
    { stdout: '{"diagnostics":[{"severity":"error","message":"broken"}]}\n' },
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: ctx.masks,
    stderr: `${ctx.errMasks}preview error: broken\n`,
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
    ctx.mask,
    ctx.preview,
  ]);
});

test('it fails when a preview that exits 0 prints no JSON plan', async () => {
  const ctx = await setupTest();

  ctx.answers.push({}, {}, { stdout: 'Previewing update\n' });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: ctx.masks,
    stderr: `${ctx.errMasks}preview-prod: the preview printed no JSON plan\n`,
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
    ctx.mask,
    ctx.preview,
  ]);
});

test('it stops before the preview with the sdk build s status when the build fails', async () => {
  const ctx = await setupTest();

  ctx.answers.push({
    exitCode: 2,
    stderr:
      '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\nerror: script "sdk:build" exited with code 2\n',
  });

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\nerror: script "sdk:build" exited with code 2\n',
  });

  expect(lstatSync(join(ctx.runnerTemp, 'plan.json'), { throwIfNoEntry: false })).toBeUndefined();

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
  ]);
});

test('it stops before the preview with the provider build s status when the build fails', async () => {
  const ctx = await setupTest();

  ctx.answers.push(
    {},
    {
      exitCode: 1,
      stderr:
        '$ cd provider && go build -o bin/pulumi-resource-onidel ./cmd/pulumi-resource-onidel\nerror: script "provider:build" exited with code 1\n',
    },
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      '$ cd provider && go build -o bin/pulumi-resource-onidel ./cmd/pulumi-resource-onidel\nerror: script "provider:build" exited with code 1\n',
  });

  expect(lstatSync(join(ctx.runnerTemp, 'plan.json'), { throwIfNoEntry: false })).toBeUndefined();

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
  ]);
});

test('it previews nothing when op leaves a named value unset', async () => {
  const ctx = await setupTest();

  delete ctx.resolved['ONIDEL_API_KEY'];
  ctx.answers.push({}, {});

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'mask-deploy-secrets: op run set no ONIDEL_API_KEY\n',
  });

  expect(lstatSync(join(ctx.runnerTemp, 'plan.json'), { throwIfNoEntry: false })).toBeUndefined();

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
    ctx.mask,
  ]);
});

test('it fails with no call when the program has no infra directory', async () => {
  const ctx = await setupTest();

  const missing = join(ctx.runnerTemp, 'program');

  const result = await ctx.run({ program: missing });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: `preview-prod: no directory at ${join(missing, 'infra')}\n`,
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it refuses to run without the runner temp folder', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({ runnerTemp: '' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'preview-prod: set RUNNER_TEMP\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});

test('it refuses to run without the program checkout', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({ program: '' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'preview-prod: set PROGRAM\n',
  });

  expect(ctx.calls).toStrictEqual([]);
});
