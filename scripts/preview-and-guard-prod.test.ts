import { expect, mock, test } from 'bun:test';
import { lstatSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { previewAndGuardProd } from './preview-and-guard-prod.ts';
import { probeDirectory } from './probe-directory.ts';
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

  // what op's resolve answers, which a test may change before the run
  const resolved: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    ONIDEL_API_KEY: 'onidel-key-1234',
  };

  // the retry checks the folder it runs in on disk, and the plan lands in the runner's temp folder
  await mkdir(join(program, 'infra'), { recursive: true });
  await mkdir(runnerTemp);
  await writeFile(githubOutput, '');
  await writeFile(githubStepSummary, '');

  const runner = buildStubStreamedRunner(
    (call) => buildStubOpRunEnv(envFile, resolved)(call),
    () => answers.shift(),
  );

  return {
    runnerTemp,
    githubOutput,
    githubStepSummary,
    resolved,

    // what the SDK build, the provider build, the preview and the guard answer, in that order;
    // the stand-in answers op's resolve of the env file
    answers,
    calls: runner.calls,
    run: async (given: Readonly<{ program?: string; runnerTemp?: string }> = {}) => {
      const printOut = mock<(text: string) => void>();
      const printErr = mock<(text: string) => void>();

      const exitCode = await previewAndGuardProd({
        run: runner.run,
        clock: { sleep: () => Promise.resolve() },
        readText: (path) =>
          path === envFile
            ? Promise.resolve('ONIDEL_API_KEY=op://cloud-deploy/onidel/credential\n')
            : Promise.reject(new Error(`ENOENT: no such file or directory, open '${path}'`)),
        probeDirectory,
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
      argv: ['pulumi', 'preview', '--stack', 'prod', '--refresh', '--run-program', '--json'],
      options: { cwd: join(program, 'infra'), env: resolved },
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
    stderr: `$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n${ctx.errMasks}`,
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
    stderr: `$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n${ctx.errMasks}`,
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
    stderr: `$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n${ctx.errMasks}the preview failed (exit 255)\n`,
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
    stderr: `$ tsrs -p sdk/onidel/tsconfig.json && cp sdk/onidel/package.json sdk/onidel/bin/package.json\n${ctx.errMasks}`,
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

test('it previews nothing and gives no verdict when op leaves a named value unset', async () => {
  const ctx = await setupTest();

  delete ctx.resolved['ONIDEL_API_KEY'];
  ctx.answers.push({}, {});

  const result = await ctx.run();

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: 'mask-deploy-secrets: op run set no ONIDEL_API_KEY\n',
  });

  const output = await readFile(ctx.githubOutput, 'utf8');
  const summary = await readFile(ctx.githubStepSummary, 'utf8');

  expect({ output, summary }).toStrictEqual({ output: '', summary: '' });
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
    stderr: `preview-and-guard-prod: no directory at ${join(missing, 'infra')}\n`,
  });

  expect(ctx.calls).toStrictEqual([]);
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
