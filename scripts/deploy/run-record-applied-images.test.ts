import { expect, test } from 'bun:test';
import { buildStubRunner } from '../src/test-utils/build-stub-runner.ts';
import { runRecordAppliedImages } from './run-record-applied-images.ts';

function setupTest() {
  const built = {
    FILES_IMAGE:
      'ghcr.io/zgeoff/cloud-files:new@sha256:1111111111111111111111111111111111111111111111111111111111111111',
    PEPYS_IMAGE:
      'ghcr.io/zgeoff/cloud-pepys:new@sha256:2222222222222222222222222222222222222222222222222222222222222222',
    BOXXY_IMAGE:
      'ghcr.io/zgeoff/cloud-boxxy:new@sha256:3333333333333333333333333333333333333333333333333333333333333333',
  };

  const errors: string[] = [];
  const stub = buildStubRunner(() => ({ stdout: '{"id":7}' }));

  return {
    built,
    stub,
    errors,
    run: (env: Readonly<Record<string, string>>) =>
      runRecordAppliedImages({
        env: { GITHUB_REPOSITORY: 'owner/repo', REVISION: 'abc', ...env },
        run: stub.run,
        printErr: (text) => {
          errors.push(text);
        },
      }),
  };
}

test('it records the apply as a deployment with the shipped images and a success status', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run(ctx.built);

  expect(exitCode).toBe(0);

  expect(ctx.stub.calls.map((call) => call.argv)).toStrictEqual([
    ['gh', 'api', '--method', 'POST', 'repos/owner/repo/deployments', '--input', '-'],
    [
      'gh',
      'api',
      '--method',
      'POST',
      'repos/owner/repo/deployments/7/statuses',
      '-f',
      'state=success',
    ],
  ]);

  expect(JSON.parse(ctx.stub.calls[0]?.stdin ?? '')).toMatchObject({
    ref: 'abc',
    environment: 'prod-images',
    payload: {
      images: {
        files: ctx.built.FILES_IMAGE,
        pepys: ctx.built.PEPYS_IMAGE,
        boxxy: ctx.built.BOXXY_IMAGE,
      },
    },
  });
});

test('it records nothing when the run built no image of one', async () => {
  const ctx = setupTest();

  const exitCode = await ctx.run({ ...ctx.built, BOXXY_IMAGE: '' });

  expect(exitCode).toBe(1);
  expect(ctx.stub.calls).toStrictEqual([]);

  expect(ctx.errors).toStrictEqual([
    'BOXXY_IMAGE is empty: no image of boxxy reached the deploy\n',
  ]);
});
