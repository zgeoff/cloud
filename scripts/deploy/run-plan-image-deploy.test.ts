import { expect, test } from 'bun:test';
import type { StubHandler } from '../src/test-utils/build-stub-runner.ts';
import { buildStubRunner } from '../src/test-utils/build-stub-runner.ts';
import { runPlanImageDeploy } from './run-plan-image-deploy.ts';

function setupTest(deployments: string) {
  const built = {
    FILES_IMAGE:
      'ghcr.io/zgeoff/cloud-files:new@sha256:1111111111111111111111111111111111111111111111111111111111111111',
    PEPYS_IMAGE:
      'ghcr.io/zgeoff/cloud-pepys:new@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    BOXXY_IMAGE:
      'ghcr.io/zgeoff/cloud-boxxy:new@sha256:3333333333333333333333333333333333333333333333333333333333333333',
  };

  const pinned = `config:
  geoff-cloud:files:
    image: ghcr.io/zgeoff/cloud-files:old@sha256:3333333333333333333333333333333333333333333333333333333333333333
  geoff-cloud:pepys:
    image: ghcr.io/zgeoff/cloud-pepys:new@sha256:2222222222222222222222222222222222222222222222222222222222222222
  geoff-cloud:boxxy:
    image: ghcr.io/zgeoff/cloud-boxxy:new@sha256:3333333333333333333333333333333333333333333333333333333333333333
`;

  const outputs: string[] = [];
  const summary: string[] = [];
  const errors: string[] = [];

  const handler: StubHandler = (call) => {
    const [program, verb] = call.argv;

    if (program === 'git' && verb === 'rev-parse') {
      return { stdout: 'deployedcommit\n' };
    }

    if (program === 'git' && verb === 'show') {
      return { stdout: pinned };
    }

    return program === 'gh' ? { stdout: deployments } : undefined;
  };

  const stub = buildStubRunner(handler);

  return {
    built,
    outputs,
    summary,
    errors,
    stub,
    run: (env: Readonly<Record<string, string>>) =>
      runPlanImageDeploy({
        env: {
          GITHUB_REPOSITORY: 'owner/repo',
          GITHUB_OUTPUT: 'output',
          GITHUB_STEP_SUMMARY: 'summary',
          ...env,
        },
        run: stub.run,
        appendText: (path, text) => {
          (path === 'output' ? outputs : summary).push(text);

          return Promise.resolve();
        },
        printErr: (text) => {
          errors.push(text);
        },
      }),
  };
}

test('it reports a change and the pins the stack holds when no apply is recorded', async () => {
  const ctx = setupTest('[]');

  const exitCode = await ctx.run(ctx.built);

  expect(exitCode).toBe(0);

  expect(ctx.outputs).toStrictEqual([
    [
      'changed=true',
      'files=ghcr.io/zgeoff/cloud-files:old@sha256:3333333333333333333333333333333333333333333333333333333333333333',
      'pepys=ghcr.io/zgeoff/cloud-pepys:new@sha256:2222222222222222222222222222222222222222222222222222222222222222',
      'boxxy=ghcr.io/zgeoff/cloud-boxxy:new@sha256:3333333333333333333333333333333333333333333333333333333333333333',
      '',
    ].join('\n'),
  ]);

  expect(ctx.summary).toStrictEqual([
    'The run built new images for files, which the apply ships.\n',
  ]);

  expect(ctx.errors).toStrictEqual([]);
});

test('it reports no change when the recorded apply of the deployed commit shipped the built images', async () => {
  const images = {
    files:
      'ghcr.io/zgeoff/cloud-files:new@sha256:1111111111111111111111111111111111111111111111111111111111111111',
    pepys:
      'ghcr.io/zgeoff/cloud-pepys:new@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    boxxy:
      'ghcr.io/zgeoff/cloud-boxxy:new@sha256:3333333333333333333333333333333333333333333333333333333333333333',
  };

  const ctx = setupTest(JSON.stringify([{ sha: 'deployedcommit', payload: { images } }]));

  const exitCode = await ctx.run(ctx.built);

  expect(exitCode).toBe(0);
  expect(ctx.outputs[0]).toStartWith('changed=false\n');
  expect(ctx.summary).toStrictEqual(['The stack holds every image the run built.\n']);
});

test('it fails before any lookup when the run built no image of one', async () => {
  const ctx = setupTest('[]');

  const exitCode = await ctx.run({ ...ctx.built, FILES_IMAGE: '' });

  expect(exitCode).toBe(1);
  expect(ctx.stub.calls).toStrictEqual([]);
  expect(ctx.outputs).toStrictEqual([]);

  expect(ctx.errors).toStrictEqual([
    'FILES_IMAGE is empty: no image of files reached the deploy\n',
  ]);
});
