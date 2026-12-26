import { expect, mock, test } from 'bun:test';
import { lstatSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { previewAndGuardProd } from './preview-and-guard-prod.ts';
import { buildStubOpRunEnv } from './src/test-utils/build-stub-op-run-env.ts';
import type { StubAnswer } from './src/test-utils/build-stub-runner.ts';
import { buildStubStreamedRunner } from './src/test-utils/build-stub-streamed-runner.ts';

async function setupTest() {
  const temp = createTempDir('preview-and-guard-prod-');
  const program = join(temp.path, 'program');
  const runnerTemp = join(temp.path, 'runner');
  const githubOutput = join(temp.path, 'output');
  const githubStepSummary = join(temp.path, 'summary');
  const answers: StubAnswer[] = [];
  const envFile = join(program, '.env');

  await mkdir(join(program, 'infra'), { recursive: true });
  await mkdir(runnerTemp);
  await writeFile(githubOutput, '');
  await writeFile(githubStepSummary, '');
  await writeFile(envFile, 'ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n');

  const runner = buildStubStreamedRunner(
    buildStubOpRunEnv(envFile, { ONIDEL_API_KEY: 'onidel-key-1234' }),
    () => answers.shift(),
  );

  return {
    runnerTemp,
    githubOutput,
    githubStepSummary,

    // what the SDK build, the provider build, the preview and the guard answer, in that order;
    // the stand-in answers the mask's op run
    answers,
    calls: runner.calls,
    run: async (given: Readonly<{ program?: string; runnerTemp?: string }> = {}) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const exitCode = await previewAndGuardProd({
        run: runner.run,
        clock: { sleep: () => Promise.resolve() },
        program,
        runnerTemp,
        githubOutput,
        githubStepSummary,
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
      argv: ['op', 'run', '--no-masking', `--env-file=${envFile}`, '--', 'env', '-0'],
      options: {},
    },
    masks: `::add-mask::onidel-key-1234\nmask-deploy-secrets: masked 1 of the 1 values in ${envFile}\n`,

    // op's masking stays off: it races and kills the run, and mask-deploy-secrets.ts masks instead
    preview: {
      argv: [
        'op',
        'run',
        '--no-masking',
        '--env-file=../.env',
        '--',
        'pulumi',
        'preview',
        '--stack',
        'prod',
        '--refresh',
        '--json',
      ],
      options: { cwd: join(program, 'infra') },
    },
    guard: {
      argv: ['bun', 'run', '--silent', 'ci:check-prod-plan', join(runnerTemp, 'plan.json')],
      options: {},
    },
  };
}

test('it passes the plan with verdict apply and shows the guard s text', async () => {
  const ctx = await setupTest();

  ctx.answers.push(
    {
      stderr:
        '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
    },
    {},
    { stdout: '{"steps":[{"op":"same"}]}\n' },
    {
      stdout:
        'apply: the plan changes no tailnet policy, and deletes or replaces no namespace or Kubernetes provider\n',
    },
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.masks}apply: the plan changes no tailnet policy, and deletes or replaces no namespace or Kubernetes provider\n`,
    stderr:
      '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
  });

  const output = await readFile(ctx.githubOutput, 'utf8');
  const summary = await readFile(ctx.githubStepSummary, 'utf8');
  const plan = await readFile(join(ctx.runnerTemp, 'plan.json'), 'utf8');

  expect({ output, summary, plan }).toStrictEqual({
    output: 'verdict=apply\n',
    summary:
      'apply: the plan changes no tailnet policy, and deletes or replaces no namespace or Kubernetes provider\n',
    plan: '{"steps":[{"op":"same"}]}\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
    ctx.mask,
    ctx.preview,
    ctx.guard,
  ]);
});

test('it holds the plan with verdict hold when the guard exits 3', async () => {
  const ctx = await setupTest();

  ctx.answers.push(
    {
      stderr:
        '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
    },
    {},
    { stdout: '{"steps":[{"op":"update"}]}\n' },
    {
      stdout: 'hold: update of the tailnet policy urn:a\n',
      exitCode: 3,
    },
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 0,
    stdout: `${ctx.masks}hold: update of the tailnet policy urn:a\n`,
    stderr:
      '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
  });

  const output = await readFile(ctx.githubOutput, 'utf8');
  const summary = await readFile(ctx.githubStepSummary, 'utf8');
  const plan = await readFile(join(ctx.runnerTemp, 'plan.json'), 'utf8');

  expect({ output, summary, plan }).toStrictEqual({
    output: 'verdict=hold\n',
    summary: 'hold: update of the tailnet policy urn:a\n',
    plan: '{"steps":[{"op":"update"}]}\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
    ctx.mask,
    ctx.preview,
    ctx.guard,
  ]);
});

test('it shows the guard s text then fails naming the preview s status when the preview fails', async () => {
  const ctx = await setupTest();

  ctx.answers.push(
    {
      stderr:
        '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
    },
    {},
    { exitCode: 255 },
    {
      stdout: 'The plan is not JSON.\n',
      exitCode: 1,
    },
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: `${ctx.masks}The plan is not JSON.\n`,
    stderr:
      '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\nthe preview failed (exit 255)\n',
  });

  const output = await readFile(ctx.githubOutput, 'utf8');
  const summary = await readFile(ctx.githubStepSummary, 'utf8');
  const plan = await readFile(join(ctx.runnerTemp, 'plan.json'), 'utf8');

  expect({ output, summary, plan }).toStrictEqual({
    output: '',
    summary: 'The plan is not JSON.\n',
    plan: '',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
    ctx.mask,
    ctx.preview,
    ctx.guard,
  ]);
});

test('it fails with no verdict when the guard fails with any other status', async () => {
  const ctx = await setupTest();

  ctx.answers.push(
    {
      stderr:
        '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
    },
    {},
    { stdout: '{"steps":[]}\n' },
    {
      stdout: 'usage: check-prod-plan.ts <preview digest>\n',
      exitCode: 2,
    },
  );

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: `${ctx.masks}usage: check-prod-plan.ts <preview digest>\n`,
    stderr:
      '$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n',
  });

  const output = await readFile(ctx.githubOutput, 'utf8');
  const summary = await readFile(ctx.githubStepSummary, 'utf8');

  expect({ output, summary }).toStrictEqual({
    output: '',
    summary: 'usage: check-prod-plan.ts <preview digest>\n',
  });

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
    ctx.mask,
    ctx.preview,
    ctx.guard,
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

  const output = await readFile(ctx.githubOutput, 'utf8');
  const summary = await readFile(ctx.githubStepSummary, 'utf8');

  expect({ output, summary }).toStrictEqual({ output: '', summary: '' });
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

  const output = await readFile(ctx.githubOutput, 'utf8');
  const summary = await readFile(ctx.githubStepSummary, 'utf8');

  expect({ output, summary }).toStrictEqual({ output: '', summary: '' });
  expect(lstatSync(join(ctx.runnerTemp, 'plan.json'), { throwIfNoEntry: false })).toBeUndefined();

  expect(ctx.calls.map((call) => ({ argv: call.argv, options: call.options }))).toStrictEqual([
    ctx.build,
    ctx.provider,
  ]);
});

test('it refuses to run without the runner temp folder', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({ runnerTemp: '' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'preview-and-guard-prod: set RUNNER_TEMP\n',
  });

  const output = await readFile(ctx.githubOutput, 'utf8');
  const summary = await readFile(ctx.githubStepSummary, 'utf8');

  expect({ output, summary }).toStrictEqual({ output: '', summary: '' });
  expect(ctx.calls).toStrictEqual([]);
});

test('it refuses to run without the program checkout', async () => {
  const ctx = await setupTest();
  const result = await ctx.run({ program: '' });

  expect(result).toStrictEqual({
    exitCode: 2,
    stdout: '',
    stderr: 'preview-and-guard-prod: set PROGRAM\n',
  });

  const output = await readFile(ctx.githubOutput, 'utf8');
  const summary = await readFile(ctx.githubStepSummary, 'utf8');

  expect({ output, summary }).toStrictEqual({ output: '', summary: '' });
  expect(ctx.calls).toStrictEqual([]);
});
