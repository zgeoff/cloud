import { expect, test } from 'bun:test';
import { lstatSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStubBin, readStubCalls } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { runBashScript } from './src/test-utils/run-bash-script.ts';

async function setupTest() {
  const temp = createTempDir('preview-and-guard-prod-');
  const repo = join(temp.path, 'repo');
  const program = join(repo, 'program');
  const runner = join(temp.path, 'runner');
  const output = join(temp.path, 'output');
  const summary = join(temp.path, 'summary');

  await mkdir(program, { recursive: true });
  await mkdir(runner);
  await writeFile(output, '');
  await writeFile(summary, '');

  return {
    tempDirectory: temp.path,
    stubDirectory: join(temp.path, 'bin'),
    script: join(import.meta.dir, 'preview-and-guard-prod.sh'),
    commands: ['bash', 'dirname', 'mktemp', 'rm', 'tee', 'grep', 'cat'],
    cwd: repo,
    env: {
      PROGRAM: program,
      RUNNER_TEMP: runner,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
    },

    // the calls the script makes
    build: { argv: ['bun', 'run', 'sdk:build'], cwd: program },
    preview: {
      argv: ['bun', 'run', '--silent', 'preview', '--', '--refresh', '--json'],
      cwd: program,
    },
    guard: {
      argv: ['bun', 'run', '--silent', 'ci:check-prod-plan', join(runner, 'plan.json')],
      cwd: repo,
    },
  };
}

test('it passes the plan with verdict apply and shows the guard s text', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: ['run', 'sdk:build'],
        stderr:
          '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
      },
      { args: ['run', '--silent', 'preview'], stdout: '{"steps":[{"op":"same"}]}\n' },
      {
        args: ['run', '--silent', 'ci:check-prod-plan'],
        stdout: 'apply: the plan changes no tailnet policy\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'apply: the plan changes no tailnet policy\n',
    stderr:
      '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
  });

  const output = await readFile(ctx.env.GITHUB_OUTPUT, 'utf8');
  const summary = await readFile(ctx.env.GITHUB_STEP_SUMMARY, 'utf8');
  const plan = await readFile(join(ctx.env.RUNNER_TEMP, 'plan.json'), 'utf8');

  expect({ output, summary, plan }).toStrictEqual({
    output: 'verdict=apply\n',
    summary: 'apply: the plan changes no tailnet policy\n',
    plan: '{"steps":[{"op":"same"}]}\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([ctx.build, ctx.preview, ctx.guard]);
});

test('it holds the plan with verdict hold when the guard exits 3', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: ['run', 'sdk:build'],
        stderr:
          '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
      },
      { args: ['run', '--silent', 'preview'], stdout: '{"steps":[{"op":"update"}]}\n' },
      {
        args: ['run', '--silent', 'ci:check-prod-plan'],
        stdout: 'hold: update of the tailnet policy urn:a\n',
        exitCode: 3,
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: 'hold: update of the tailnet policy urn:a\n',
    stderr:
      '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
  });

  const output = await readFile(ctx.env.GITHUB_OUTPUT, 'utf8');
  const summary = await readFile(ctx.env.GITHUB_STEP_SUMMARY, 'utf8');
  const plan = await readFile(join(ctx.env.RUNNER_TEMP, 'plan.json'), 'utf8');

  expect({ output, summary, plan }).toStrictEqual({
    output: 'verdict=hold\n',
    summary: 'hold: update of the tailnet policy urn:a\n',
    plan: '{"steps":[{"op":"update"}]}\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([ctx.build, ctx.preview, ctx.guard]);
});

test('it shows the guard s text then fails naming the preview s status when the preview fails', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: ['run', 'sdk:build'],
        stderr:
          '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
      },
      { args: ['run', '--silent', 'preview'], exitCode: 255 },
      {
        args: ['run', '--silent', 'ci:check-prod-plan'],
        stdout: 'The plan is not JSON.\n',
        exitCode: 1,
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: 'The plan is not JSON.\n',
    stderr:
      '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\nthe preview failed (exit 255)\n',
  });

  const output = await readFile(ctx.env.GITHUB_OUTPUT, 'utf8');
  const summary = await readFile(ctx.env.GITHUB_STEP_SUMMARY, 'utf8');
  const plan = await readFile(join(ctx.env.RUNNER_TEMP, 'plan.json'), 'utf8');

  expect({ output, summary, plan }).toStrictEqual({
    output: '',
    summary: 'The plan is not JSON.\n',
    plan: '',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([ctx.build, ctx.preview, ctx.guard]);
});

test('it fails with no verdict when the guard fails with any other status', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: ['run', 'sdk:build'],
        stderr:
          '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
      },
      { args: ['run', '--silent', 'preview'], stdout: '{"steps":[]}\n' },
      {
        args: ['run', '--silent', 'ci:check-prod-plan'],
        stdout: 'usage: check-prod-plan.ts <preview digest>\n',
        exitCode: 2,
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: 'usage: check-prod-plan.ts <preview digest>\n',
    stderr:
      '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
  });

  const output = await readFile(ctx.env.GITHUB_OUTPUT, 'utf8');
  const summary = await readFile(ctx.env.GITHUB_STEP_SUMMARY, 'utf8');

  expect({ output, summary }).toStrictEqual({
    output: '',
    summary: 'usage: check-prod-plan.ts <preview digest>\n',
  });

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([ctx.build, ctx.preview, ctx.guard]);
});

test('it stops before the preview with the sdk build s status when the build fails', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', {
    answers: [
      {
        args: ['run', 'sdk:build'],
        exitCode: 2,
        stderr:
          '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\nerror: script "sdk:build" exited with code 2\n',
      },
    ],
  });

  const result = await runBashScript({ ...ctx, args: [] });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr:
      '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\nerror: script "sdk:build" exited with code 2\n',
  });

  const output = await readFile(ctx.env.GITHUB_OUTPUT, 'utf8');
  const summary = await readFile(ctx.env.GITHUB_STEP_SUMMARY, 'utf8');

  expect({ output, summary }).toStrictEqual({ output: '', summary: '' });

  expect(
    lstatSync(join(ctx.env.RUNNER_TEMP, 'plan.json'), { throwIfNoEntry: false }),
  ).toBeUndefined();

  expect(
    readStubCalls(ctx.stubDirectory).map((call) => ({
      argv: [call.name, call.argv].flat(),
      cwd: call.cwd,
    })),
  ).toStrictEqual([ctx.build]);
});

test('it refuses to run without the runner temp folder', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', { answers: [] });

  const { RUNNER_TEMP: _, ...env } = ctx.env;

  const result = await runBashScript({ ...ctx, args: [], env });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'preview-and-guard-prod: set RUNNER_TEMP\n',
  });

  const output = await readFile(ctx.env.GITHUB_OUTPUT, 'utf8');
  const summary = await readFile(ctx.env.GITHUB_STEP_SUMMARY, 'utf8');

  expect({ output, summary }).toStrictEqual({ output: '', summary: '' });
  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});

test('it refuses to run without the program checkout', async () => {
  const ctx = await setupTest();

  createStubBin(ctx.stubDirectory, 'bun', { answers: [] });

  const { PROGRAM: _, ...env } = ctx.env;

  const result = await runBashScript({ ...ctx, args: [], env });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'preview-and-guard-prod: set PROGRAM\n',
  });

  const output = await readFile(ctx.env.GITHUB_OUTPUT, 'utf8');
  const summary = await readFile(ctx.env.GITHUB_STEP_SUMMARY, 'utf8');

  expect({ output, summary }).toStrictEqual({ output: '', summary: '' });
  expect(readStubCalls(ctx.stubDirectory)).toStrictEqual([]);
});
